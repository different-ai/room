"""Build, round-trip and restore self-contained project archives on macOS."""
import gzip
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
import recovery as r
from clean import STATE, exclusive, free, guards, permitted


def root(kind):
    path = r.HOME / {'Cap':'Library/Application Support/so.cap.desktop/recordings',
                     'Ableton':'Music/Ableton/Live Recordings'}[kind]
    if path.resolve(strict=True)!=path: raise r.Skip('redirected project library')
    return path


def ready(kind):
    processes=guards()
    if (kind=='Cap' and b'/Cap.app/' in processes) or (kind=='Ableton' and
        (b'/Ableton Live' in processes or b'/Contents/MacOS/Live' in processes)):
        raise r.Skip('Close '+kind+' before archiving')


def matches(kind,top):
    if top.name.startswith('.') or not top.is_dir() or top.is_symlink(): return False
    if kind=='Cap': return top.suffix=='.cap' and (top/'recording-meta.json').is_file() and (top/'content').is_dir()
    return (re.fullmatch(r'\d{4}-\d\d-\d\d \d{6} Temp Project',top.name) and
            (top/'Samples').is_dir() and (top/'Ableton Project Info').is_dir())


def references(kind,top):
    if kind=='Ableton':
        def fail(error): raise error
        for base,_,files in os.walk(top.parent.parent,onerror=fail):
            for name in files:
                if not name.lower().endswith('.als'): continue
                path=Path(base)/name
                if path.is_symlink() or not path.stat().st_blocks or top in path.parents:
                    raise r.Skip('unverifiable Live set')
                with gzip.open(path) as f:
                    data=f.read(64*1024*1024)
                if len(data)>=64*1024*1024 or os.fsencode(top.name) in data:
                    raise r.Skip('referenced or unreadable Live set')
    else:
        for path in top.rglob('*.json'):
            if path.stat().st_size>16*1024*1024: raise r.Skip('large project metadata')
            data=json.loads(path.read_bytes())
            def check(v):
                if isinstance(v,dict):
                    for field in v.values(): check(field)
                elif isinstance(v,list):
                    for field in v: check(field)
                elif isinstance(v,str) and (v.startswith(('/','~/','file:')) or '..' in v.split('/')):
                    raise r.Skip('external project reference')
            check(data)


def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1048576),b''): h.update(block)
    return h.hexdigest()


def tree(top):
    entries={}
    todo=[top]
    while todo:
        path=todo.pop()
        s=path.lstat()
        folder=stat.S_ISDIR(s.st_mode)
        if not folder and (not stat.S_ISREG(s.st_mode) or s.st_nlink!=1): raise r.Skip('linked entry')
        if r.pinned(path,s,path.name in ('.DS_Store','Icon\r')): raise r.Skip('protected')
        n=r.LIB.listxattr(os.fsencode(path),r.BUFFER,len(r.BUFFER),1)
        if n<0: raise r.Skip('cannot verify attributes')
        fork=digest(path/'..namedfork/rsrc') if b'com.apple.ResourceFork' in r.BUFFER.raw[:n].split(b'\0') else None
        entries[str(path.relative_to(top))]=(None if folder else digest(path),fork)
        if folder: todo.extend(path.iterdir())
    return entries


def signature(entries):
    return hashlib.sha256(json.dumps(entries,sort_keys=True).encode()).hexdigest()


def source_state(top):
    # Reads for packaging change atime. Track all other changes, including a
    # replacement with identical contents, until the cloud receipt arrives.
    entries={}
    for path in [top,*top.rglob('*')]:
        s=path.lstat()
        entries[str(path.relative_to(top))]=(s.st_dev,s.st_ino,s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    return signature(entries)


def unpack(archive,where,expected):
    subprocess.run(['/usr/bin/ditto','-x','-k',str(archive),str(where)],check=True,stderr=subprocess.PIPE)
    top=where/archive.stem
    if list(where.iterdir())!=[top] or signature(tree(top))!=expected: raise r.Skip('restore verification failed')
    return top


def pack(top,archive):
    expected=signature(tree(top))
    with tempfile.TemporaryDirectory(dir=archive.parent) as tmp:
        tmp=Path(tmp)
        z=tmp/'record.zip'
        subprocess.run(['/usr/bin/ditto','-c','-k','--sequesterRsrc','--keepParent','--zlibCompressionLevel','0',
                        str(top),str(z)],check=True,stderr=subprocess.PIPE)
        bundle=tmp/archive.name
        exclusive(z,bundle)
        check=tmp/'verify'
        check.mkdir()
        unpack(bundle,check,expected)
        if signature(tree(top))!=expected: raise r.Skip('source changed')
        exclusive(bundle,archive)
    return expected


def inventory(kind,hours):
    if hours<720: raise r.Skip('minimum age is 30 days')
    ready(kind)
    items=[]
    before=r.snapshots()
    if before is None: raise r.Skip('unknown snapshots')
    for top in root(kind).iterdir():
        if not matches(kind,top): continue
        try:
            size,logical,_,_=r.measure(top,r.NOW-hours*3600,[],True)
            if size<50_000_000: continue
            s=top.lstat()
            name=top.name+'.zip'
            if hashlib.sha256(os.fsencode(kind+'/'+name)).hexdigest() in r.pins: continue
            items.append(dict(name=name,allocated=size,bytes=logical,lastUsed=int(s.st_mtime),
                identity=f'{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}',folder=kind,
                conflict=os.path.lexists(r.CLOUD/'Room'/kind/name) or os.path.lexists(STATE/'staging'/kind/name)))
        except (r.Skip,OSError): continue
    if before!=r.snapshots(): raise r.Skip('snapshots changed')
    return sorted(items,key=lambda x:x['lastUsed'])


def manage(req):
    kind=req['folder']
    action=req['action']
    if action=='inventory': return inventory(kind,req['hours'])
    item=req['item']
    name=item['name']
    if not name.endswith('.zip') or name.startswith('.') or '/' in name or not re.fullmatch('[a-f0-9-]{13}',req['id']):
        raise r.Skip('invalid project')
    top=root(kind)/name[:-4]
    folder=STATE/'staging'/kind
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    if folder.resolve()!=folder or folder.stat().st_uid!=os.getuid(): raise r.Skip('unsafe staging')
    archive=folder/name
    record=STATE/('project-'+req['id']+'.json')
    ready(kind)
    if action=='pack':
        if item not in inventory(kind,req['hours']) or item['conflict']: raise r.Skip('project changed')
        if free()<item['bytes']*2+3_000_000_000: raise r.Skip('insufficient room to verify restore')
        version=source_state(top)
        references(kind,top)
        expected=pack(top,archive)
        sha=digest(archive)
        if source_state(top)!=version: raise r.Skip('project changed while packaging')
        with record.open('x') as f:
            json.dump(dict(name=name,kind=kind,tree=expected,sha=sha,version=version,bytes=item['bytes']),f)
            f.flush()
            os.fsync(f.fileno())
        return dict(sha=sha)
    saved=json.loads(record.read_text())
    if saved['kind']!=kind or saved['name']!=name or saved['sha']!=req['hash']: raise r.Skip('receipt mismatch')
    if action=='restore':
        if os.path.lexists(top) or archive.is_symlink() or not archive.is_file() or digest(archive)!=saved['sha']:
            raise r.Skip('cannot restore over an existing project or altered package')
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            restored=unpack(archive,Path(tmp),saved['tree'])
            ready(kind)
            exclusive(restored,top)
        archive.unlink()
        return dict(restored=True)
    if action!='finish' or not matches(kind,top) or str(top) in r.opened: raise r.Skip('project in use')
    cloud=r.CLOUD/'Room'/kind/name
    if cloud.resolve()!=cloud or not cloud.is_file() or cloud.lstat().st_blocks or cloud.lstat().st_size!=req['size']:
        raise r.Skip('cloud eviction not confirmed')
    s=top.lstat()
    if item['identity']!=f'{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}': raise r.Skip('source replaced')
    references(kind,top)
    entries=tree(top)
    if signature(entries)!=saved['tree'] or not permitted(req['target']): raise r.Skip('changed, paused or goal met')
    ready(kind)
    size,_,_,_=r.measure(top,float('inf'),[],True)
    if size!=item['allocated'] or saved['version']!=source_state(top): raise r.Skip('project or allocation changed')
    if str(top) in r.opened or hashlib.sha256(os.fsencode(kind+'/'+name)).hexdigest() in r.pins:
        raise r.Skip('busy or pinned')
    # Isolate the verified tree first. Never recursively remove new entries.
    hidden=folder/('original-'+req['id'])
    exclusive(top,hidden)
    try:
        if tree(hidden)!=entries or str(hidden) in r.opened_paths() or not permitted(req['target']):
            raise r.Skip('project changed or no longer needed')
    except BaseException:
        exclusive(hidden,top)
        raise
    for rel,(sha,_) in reversed(list(entries.items())):
        path=hidden/rel
        if sha is None: path.rmdir()
        elif digest(path)==sha: path.unlink()
        else: raise r.Skip('changed after verification')
    return dict(released=True)


if __name__=='__main__':
    try:
        print(json.dumps(manage(json.load(sys.stdin))))
    except r.Skip as e:
        print(json.dumps({'error':str(e)}))
