"""Metadata-only macOS inventory for a reviewed Room recovery plan. Never edits a source."""
import ctypes as c
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import struct
import subprocess
import sys
import time
import unicodedata

HOME = Path.home()
DEVICE = HOME.stat().st_dev
CLOUD = HOME / 'Library/Mobile Documents/com~apple~CloudDocs'
PINS = HOME / 'Library/Application Support/Room/pins'
NOW = time.time()
LIB = c.CDLL(None, use_errno=True)
BUFFER = c.create_string_buffer(16384)
# ATTR_CMN_RETURNED_ATTRS and ATTR_CMNEXT_PRIVATESIZE. Unknown private bytes never count.
ATTRS = struct.pack('HH5I', 5, 0, 0x80000000, 0, 0, 0, 8)


def snapshots():
    volume = '/System/Volumes/Data'
    try:
        if os.stat(volume).st_dev != DEVICE:
            return None
        raw = subprocess.check_output(['/usr/sbin/diskutil', 'apfs', 'listSnapshots', volume, '-plist'],
                                      stderr=subprocess.DEVNULL, timeout=5)
        return {s['SnapshotUUID'] for s in plistlib.loads(raw)['Snapshots']}
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, plistlib.InvalidFileException):
        return None


def local(value):
    path = Path(value).expanduser()
    if not path.is_absolute() or '..' in path.parts or not path.is_relative_to(HOME):
        raise ValueError('Expected a path in the home folder')
    return path


def private_bytes(path, info):
    if not info.st_size or not info.st_blocks:
        return 0
    if LIB.getattrlist(os.fsencode(path), ATTRS, BUFFER, 128, 0x21):
        return 0
    size, _, _, _, _, mask, private = struct.unpack_from('6IQ', BUFFER)
    if size < 32 or mask != 8:
        return 0
    return min(private, info.st_size, info.st_blocks * 512)


def opened_paths():
    data = subprocess.check_output(['/usr/sbin/lsof', '-nP', '-a', '-u', str(os.getuid()), '-F0n'], stderr=subprocess.DEVNULL)
    names = {os.fsdecode(v[1:]) for v in data.split(b'\0') if v.startswith(b'n/')}
    if not names:
        raise RuntimeError('Cannot determine which paths are in use')
    result = set()
    for name in names:
        while name and name not in result:
            result.add(name)
            if name == '/': break
            name = os.path.dirname(name)
    return result


def pinned(path, info, finder_metadata=False):
    if info.st_dev != DEVICE or info.st_uid != os.getuid():
        return True
    if info.st_flags and not (finder_metadata and info.st_flags == stat.UF_HIDDEN):
        return True
    if hashlib.sha256(os.fsencode(path.name)).hexdigest() in pins:
        return True
    if path.is_relative_to(HOME) and hashlib.sha256(os.fsencode(path.relative_to(HOME))).hexdigest() in pins:
        return True
    encoded = os.fsencode(path)
    n = LIB.listxattr(encoded, BUFFER, len(BUFFER), 1)
    if n < 0: return True
    names = BUFFER.raw[:n].lower()
    if any(word in names for word in (b'tag', b'pin', b'icloud', b'fileprovider', b'ubiquity')):
        return True
    if b'finderinfo' in names:
        size = LIB.getxattr(encoded, b'com.apple.FinderInfo', BUFFER, 32, 0, 1)
        # Finder marks its own folder icons and view settings invisible.
        mask = 0x800e if finder_metadata else 0xc00e
        if size != 32 or int.from_bytes(BUFFER.raw[8:10], 'big') & mask:
            return True
    return False


class Skip(Exception):
    pass


def measure(top, cutoff, parts, package=False):
    # A single busy, linked or protected descendant excludes the entire project/profile.
    if str(top) in opened or top.resolve(strict=True) != top:
        raise Skip('active or redirected')
    physical = logical = allocated = 0
    todo = [top]
    selected = set()
    while todo:
        path = todo.pop()
        s = path.lstat()
        folder = stat.S_ISDIR(s.st_mode)
        if not folder and (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1):
            raise Skip('linked or special')
        metadata = package and not folder and path != top and (
            path.name == '.DS_Store' or (path.name == 'Icon\r' and not s.st_size))
        if pinned(path, s, metadata):
            raise Skip('protected')
        if not metadata and max(s.st_mtime, s.st_birthtime, 0 if folder else s.st_atime) >= cutoff:
            raise Skip('recent')
        if folder:
            todo.extend(path.iterdir())
            continue
        if parts:
            match = next((p for p in parts if path.is_relative_to(top/p)), None)
            if not match: continue
            selected.add(str(top/match))
        if s.st_size and not s.st_blocks:
            raise Skip('not fully local')
        logical += s.st_size
        if not metadata:
            physical += private_bytes(path, s)
            allocated += min(s.st_size, s.st_blocks * 512)
    return physical, logical, sorted(selected), allocated


def worktree_profiles(rule):
    def git(root, *args):
        return subprocess.check_output(['/usr/bin/git', '--no-optional-locks', '-C', str(root), *args], stderr=subprocess.DEVNULL)
    worktrees = git(local(rule['repo']), 'worktree', 'list', '--porcelain', '-z')
    pids = set(subprocess.check_output(['/bin/ps', '-axo', 'pid=']).split())
    processes = subprocess.check_output(['/bin/ps', '-axo', 'command='])
    roots = {Path(os.fsdecode(v[9:])).resolve() for v in worktrees.split(b'\0') if v.startswith(b'worktree ')}
    for root in sorted(roots):
        base = root/'evals/results/.surfaces'
        if not base.is_dir() or base.resolve() != base or root.stat().st_dev != DEVICE: continue
        if git(root, 'ls-files', '-z', '--', 'evals/results/.surfaces/'): continue
        for path in base.glob('*/*/chrome-profile'):
            if not path.is_dir() or os.fsencode(path) in processes: continue
            if os.fsencode(path.parent.parent.name) in pids: continue
            yield path


def candidates(rule):
    if rule['kind'] == 'testCaches':
        yield from worktree_profiles(rule)
    elif 'paths' in rule:
        for path in rule['paths']:
            item = local(path)
            if item.exists(): yield item
    else:
        root = local(rule['root'])
        if root.resolve(strict=True) != root: raise Skip('redirected root')
        for p in root.iterdir():
            if p.name.startswith('.') or not fnmatch.fnmatchcase(p.name.lower(),rule['pattern'].lower()): continue
            if rule.get('discover'):
                if not re.fullmatch(r'\.[a-z0-9]{1,8}', p.suffix.lower()): continue
                if any(fnmatch.fnmatchcase(p.name.lower(), pat.lower()) for pat in rule['omit']): continue
            if rule['kind'] == 'package' and not p.is_dir(): continue
            if rule['kind'] == 'file' and not p.is_file(): continue
            yield p


def scan(rule, claimed, destinations):
    rejected = {}
    rows = []
    uncredited = 0
    groups = {}
    dest = None
    if 'to' in rule:
        dest = CLOUD/rule['to']
        if not dest.is_relative_to(CLOUD/'Room') or '..' in dest.parts or dest.resolve()!=dest:
            raise ValueError('Unsafe archive destination')
    cutoff = NOW - rule['hours']*3600
    def skip(reason): rejected[reason]=rejected.get(reason,0)+1
    for path in candidates(rule):
        try:
            if dest is not None:
                key = unicodedata.normalize('NFD', str(dest/path.name)).casefold()
                if key in destinations:
                    raise Skip('name conflict')
                try:
                    (dest/path.name).lstat()
                except FileNotFoundError:
                    pass
                else:
                    raise Skip('name conflict')
            # Direct files cannot contain earlier candidates.
            if path in claimed or any(p in claimed for p in path.parents) or (
                    rule['kind'] != 'file' and any(p.is_relative_to(path) for p in claimed)):
                raise Skip('overlap')
            private, logical, children, allocated = measure(path, cutoff, rule.get('parts', []), rule['kind'] == 'package')
            if not private and allocated >= rule['minimum']:
                uncredited += allocated
                if rule.get('discover'):
                    ext = path.suffix.lower()
                    groups[ext] = groups.get(ext, 0) + allocated
                raise Skip('no confirmed private bytes')
            if private < rule['minimum']:
                raise Skip('below minimum')
            claimed.add(path)
            if dest is not None:
                destinations.add(key)
            rows.append(dict(path=str(path),private=private,logical=logical,parts=children))
        except Skip as e:
            skip(str(e))
        except OSError:
            skip('unreadable or changed')
    rows.sort(key=lambda row: (-row['private'],row['path']))
    return dict(items=rows,excluded=rejected,uncredited=uncredited,groups=groups)


if __name__ == '__main__':
    rules = json.load(sys.stdin)
    before = snapshots()
    opened = opened_paths()
    pins = set(os.listdir(PINS)) if PINS.exists() else set()
    claimed = set()
    destinations = set()
    results = {}
    for rule in rules:
        try:
            results[rule['id']] = scan(rule, claimed, destinations)
        except (OSError, Skip, subprocess.SubprocessError):
            results[rule['id']] = dict(items=[],excluded={'source unavailable':1},unavailable=True)
    after = snapshots()
    if before != after:
        sys.exit('APFS snapshots changed during the scan. Run the review again.')
    print(json.dumps(dict(scans=results, snapshots=None if after is None else len(after))))
