"""Fixed-scope maintenance. No input paths for deletion; rediscover each candidate."""
import collections
import fcntl
import hashlib
import json
import os
import stat
import subprocess
import sys
import time
import urllib.request
import uuid
from pathlib import Path
import recovery as r

STATE = r.PINS.parent
PARTS = ('Default/Cache', 'Default/Code Cache', 'optimization_guide_model_store', 'component_crx_cache')
WHISPER = {
    'small.pt': '9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794',
    'small.en.pt': 'f953ad0fd29cacd07d5a9eda5624af0f6bcf2258be67c92b79389873d91e0872',
    'tiny.en.pt': 'd3dd57d32accea0b295c96e26691aa14d8822fac7d9d27d5dc00b4ca2826dd03',
}
DIFFUSION = {
    'mps_sd15_bins': ('sd15','ef7ea10282cd37daa1a78554a8fa1897e794aa6e753db5f769c8f61bf342a90a'),
    'mps_sd_bins_inpaint15': ('inpaint15','f2e6fd0f3993b00354a4f802cbcf6de4eef401a6a3eb781393355d84e4090842'),
}


def free():
    fs = os.statvfs(r.HOME)
    return fs.f_bavail * fs.f_frsize


def permitted(target):
    pause = STATE/'paused-until'
    if pause.exists() and int(pause.read_text()) > time.time()*1000:
        return False
    return free() < target


def guards():
    r.opened = r.opened_paths()
    r.pins = set(os.listdir(r.PINS)) if r.PINS.exists() else set()
    return subprocess.check_output(['/bin/ps', '-axo', 'command='])


def temp_root():
    root = Path(subprocess.check_output(['/usr/bin/getconf', 'DARWIN_USER_TEMP_DIR'], text=True).strip()).resolve(strict=True)
    if root.name != 'T' or root.parts[:4] != ('/', 'private', 'var', 'folders') or root.stat().st_uid != os.getuid():
        raise ValueError('Unknown temporary directory')
    return root/'opencode'


def check_temp(path):
    # This tree also hosts live worktrees, databases, credentials and drafts.
    if path.name.startswith('.') or path.is_symlink() or not path.is_dir():
        raise r.Skip('not a job directory')
    if any((path/name).exists() for name in ('.git', '.hg', '.svn', 'src', 'package.json', 'Cargo.toml')):
        raise r.Skip('working copy')


def manifest(top, cutoff, temp=False, isolated=False):
    if top.resolve(strict=True) != top or str(top) in r.opened:
        raise r.Skip('open or redirected')
    todo, entries, private = [top], {}, 0
    while todo:
        path = todo.pop()
        s = path.lstat()
        folder = stat.S_ISDIR(s.st_mode)
        if not folder and (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or (s.st_size and not s.st_blocks)):
            raise r.Skip('linked or special')
        if r.pinned(path, s) or path.name in {'.git', '.hg', '.svn', '.keep', '.room-pin', '.env'}:
            raise r.Skip('protected')
        if temp:
            if path.name in {'src','node_modules','pg_wal','objects','refs','.ssh','.aws','.config','target'}:
                raise r.Skip('working copy or protected directory')
            if not folder and path.name!='.DS_Store' and path.suffix.lower() not in {
                    '.tmp','.cache','.log','.pyc','.o','.pcm','.tsbuildinfo','.profraw'}:
                raise r.Skip('unrecognized temp contents')
        changed=s.st_ctime if temp and not (isolated and path==top) else 0
        if max(s.st_birthtime,s.st_mtime,changed,0 if folder else s.st_atime) >= cutoff:
            raise r.Skip('recent')
        entries[path.relative_to(top)] = (s.st_dev,s.st_ino,s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        if folder:
            todo.extend(path.iterdir())
        else:
            size=r.private_bytes(path,s)
            if s.st_size and not size: raise r.Skip('no private bytes')
            private += size
    return entries,private


def exclusive(src,dst):
    if r.LIB.renamex_np(os.fsencode(src),os.fsencode(dst),4):
        raise r.Skip('could not isolate')


def remove_checked(top, cutoff, target, temp=False, model=None,site=None):
    before, size = manifest(top,cutoff,temp)
    if not size and any(stat.S_ISREG(v[2]) and v[3] for v in before.values()):
        raise r.Skip('no private bytes')
    if model:
        sha = hashlib.sha256()
        if top.is_dir():
            files=sorted(p for p in top.iterdir() if p.name!='done')
            if len(files)!=1150 or (top/'done').read_bytes()!=(top/'temb_coefficients_fp32.bin').read_bytes():
                raise r.Skip('unexpected model layout')
        else:
            files=[top]
        for path in files:
            with path.open('rb') as f:
                for block in iter(lambda:f.read(1048576), b''):
                    sha.update(block)
        if sha.hexdigest()!=model:
            raise r.Skip('custom model')
    site=site or top
    processes=guards()
    if str(site) in r.opened or os.fsencode(site) in processes or not permitted(target):
        raise r.Skip('paused or goal met')
    if top.name in DIFFUSION and b'/DiffusionBee.app/' in processes:
        raise r.Skip('app running')
    if r.pinned(top,top.lstat()): raise r.Skip('protected')
    hidden = top.with_name('.room-clean-'+uuid.uuid4().hex)
    exclusive(top,hidden)
    try:
        after, actual = manifest(hidden,float('inf') if model else cutoff,temp,True)
        key = Path('.')
        if before[key][:-1]!=after[key][:-1]:
            raise r.Skip('replaced')
        before[key]=after[key]
        if before!=after or size!=actual or os.path.lexists(top) or not permitted(target) or str(hidden) in r.opened_paths():
            raise r.Skip('changed')
        # Only unlink listed entries. New files cannot be swept up by a recursive delete.
        for rel,identity in reversed(list(after.items())):
            p=hidden/rel
            s=p.lstat()
            if (s.st_dev,s.st_ino,s.st_mode)!=identity[:3]:
                raise r.Skip('identity changed')
            if stat.S_ISDIR(s.st_mode):
                p.rmdir()
            else:
                if (s.st_size,s.st_mtime_ns,s.st_ctime_ns)!=identity[3:] or s.st_nlink!=1:
                    raise r.Skip('changed during cleanup')
                p.unlink()
    except BaseException:
        exclusive(hidden,top)
        raise
    return size


def check_model(path):
    if path.name in DIFFUSION:
        variant,digest=DIFFUSION[path.name]
        url='https://huggingface.co/divamgupta/stable_diffusion_mps/resolve/main/combined_weights_'+variant+'_mps'
        length=sum(p.lstat().st_size for p in path.iterdir() if p.name!='done')
    else:
        digest=WHISPER[path.name]
        url='https://openaipublic.azureedge.net/main/whisper/models/'+digest+'/'+path.name
        length=path.stat().st_size
    with urllib.request.urlopen(urllib.request.Request(url,method='HEAD'),timeout=10) as result:
        if result.status!=200 or int(result.headers.get('Content-Length','0'))!=length:
            raise r.Skip('download unavailable')
    return digest


def execute(kind, options, target, apply):
    floor={'temp':72,'browser':48,'whisper':720,'diffusion':720}[kind]
    age=options['hours']
    if not isinstance(age,int) or age<floor or not isinstance(target,int) or target<=0 or target>10**13:
        raise ValueError('Unsafe age or target')
    cutoff=time.time()-age*3600
    before=free()
    counts=collections.Counter()
    skipped=collections.Counter()
    processes=guards()
    if kind=='browser':
        sites=list(r.worktree_profiles(options))
    elif kind=='temp':
        root=temp_root()
        if root.resolve(strict=True)!=root or root.stat().st_uid!=os.getuid():
            raise ValueError('Unsafe temp directory')
        sites=[p for p in root.iterdir() if p.is_dir() and not p.is_symlink()]
    elif kind=='diffusion':
        sites=[r.HOME/'.diffusionbee/downloads'/name for name in DIFFUSION if (r.HOME/'.diffusionbee/downloads'/name).is_dir()]
    else:
        sites=[r.HOME/'.cache/whisper'/name for name in WHISPER if (r.HOME/'.cache/whisper'/name).is_file()]
    initial=r.snapshots()
    if initial is None: raise r.Skip('unknown snapshots')
    for site in sites:
        if apply and (not permitted(target) or counts['items']>=options.get('batch',32)):
            break
        try:
            st=site.lstat()
            if max(st.st_birthtime,st.st_mtime)>=cutoff:
                raise r.Skip('recent')
            if os.fsencode(site) in processes or str(site) in r.opened:
                raise r.Skip('active')
            if kind=='diffusion' and b'/DiffusionBee.app/' in processes:
                raise r.Skip('app running')
            if kind=='browser':
                if not site.parent.parent.name.isdigit() or site.name!='chrome-profile':
                    raise r.Skip('unrecognized test')
                _,_,parts,_=r.measure(site,cutoff,PARTS)
                paths=[Path(p) for p in parts]
                if not paths: continue
            else:
                if kind=='temp': check_temp(site)
                paths=[site]
            if apply:
                processes=guards()
                if str(site) in r.opened or os.fsencode(site) in processes or r.snapshots()!=initial:
                    raise r.Skip('busy or snapshot changed')
                if kind=='browser':
                    if site not in r.worktree_profiles(options):
                        raise r.Skip('no longer inactive')
                    r.measure(site,cutoff,PARTS)
            removed=0
            for path in paths:
                if kind=='browser' and (path.relative_to(site).as_posix() not in PARTS or not path.is_dir()):
                    raise r.Skip('unexpected cache')
                if apply:
                    model=check_model(path) if kind in ('whisper','diffusion') else None
                    size=remove_checked(path,cutoff,target,kind=='temp',model,site)
                else:
                    _,size=manifest(path,cutoff,kind=='temp')
                counts['private']+=size
                removed+=1
            if removed: counts['items']+=1
        except r.Skip as e:
            skipped[str(e)]+=1
        except (OSError,subprocess.SubprocessError):
            skipped['unavailable or changed']+=1
    if not apply and r.snapshots()!=initial: raise r.Skip('snapshot changed')
    return dict(kind=kind,applied=apply,items=counts['items'],private=counts['private'],
                skipped=skipped,before=before,free=free(),at=int(time.time()*1000))


if __name__=='__main__':
    if sys.argv[1:] not in (['--preview'],['--apply']):
        sys.exit('Expected --preview or --apply')
    req=json.load(sys.stdin)
    with (STATE/'cleanup.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        print(json.dumps(execute(req['kind'],req['options'],req['target'],sys.argv[1]=='--apply')))
