"""Exercise destructive boundaries using only disposable local directories."""
import hashlib
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import clean
import projects
import recovery as r


class Maintenance(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.state = self.home/'state'
        self.state.mkdir()
        for obj, name, value in (
            (r,'HOME',self.home), (r,'PINS',self.state/'pins'), (r,'CLOUD',self.home/'cloud'),
            (r,'opened_paths',lambda:set()), (r,'snapshots',lambda:set()),
            (r,'private_bytes',lambda path,s:s.st_size),
            (projects,'STATE',self.state), (clean,'STATE',self.state),
            (clean,'free',lambda:10), (projects,'free',lambda:10**10),
        ):
            override=patch.object(obj,name,value)
            override.start()
            self.addCleanup(override.stop)
        clean.guards()

    def test_temp_boundaries(self):
        job = self.home/'job'
        nested = job/'child'
        nested.mkdir(parents=True)
        scratch = nested/'build.tmp'
        scratch.write_bytes(b'disposable')
        with self.assertRaises(ValueError):
            clean.execute('temp',{'hours':71},100,True)
        with self.assertRaisesRegex(r.Skip,'recent'):
            clean.remove_checked(job,time.time()-72*3600,100,True)
        # Future cutoff simulates old birth times in this isolated fixture.
        cutoff = time.time()+300
        for name in ['.git','draft.txt','main.js','database.db','secret.key']:
            extra=nested/name
            extra.write_bytes(b'keep')
            with self.assertRaises(r.Skip): clean.remove_checked(job,cutoff,100,True)
            extra.unlink()
        link=nested/'link.tmp'
        link.symlink_to(scratch)
        with self.assertRaises(r.Skip): clean.remove_checked(job,cutoff,100,True)
        link.unlink()
        with patch.object(r,'opened_paths',lambda:{str(job)}):
            with self.assertRaises(r.Skip): clean.remove_checked(job,cutoff,100,True)
        clean.guards()
        with self.assertRaises(r.Skip): clean.remove_checked(job,cutoff,10,True)
        (self.state/'paused-until').write_text(str(int(cutoff*1000)))
        with self.assertRaises(r.Skip): clean.remove_checked(job,cutoff,100,True)
        (self.state/'paused-until').unlink()
        self.assertEqual(scratch.read_bytes(),b'disposable')
        self.assertEqual(clean.remove_checked(job,cutoff,100,True),10)
        self.assertFalse(job.exists())

    def test_model_must_match(self):
        model=self.home/'small.pt'
        model.write_bytes(b'custom')
        with self.assertRaisesRegex(r.Skip,'custom model'):
            clean.remove_checked(model,time.time()+300,100,model=clean.WHISPER[model.name])
        self.assertTrue(model.exists())

    def test_package_receipt_and_restore(self):
        name='2020-01-01 120000 Temp Project'
        source=self.home/'Music/Ableton/Live Recordings'/name
        (source/'Samples').mkdir(parents=True)
        (source/'Ableton Project Info').mkdir()
        sample=source/'Samples/take.aif'
        sample.write_bytes(os.urandom(16384))
        expected=projects.tree(source)
        s=source.lstat()
        item=dict(name=name+'.zip',allocated=16384,bytes=16384,conflict=False,
                  identity=f'{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}')
        args=dict(folder='Ableton',hours=720,id='abcdefab-1234',item=item,target=100)
        with patch.object(projects,'inventory',lambda *a:[item]):
            receipt=projects.manage(dict(args,action='pack'))
        archive=self.state/'staging/Ableton'/item['name']
        content=archive.read_bytes()
        args.update(hash=hashlib.sha256(content).hexdigest(),size=len(content))
        self.assertEqual(args['hash'],receipt['sha'])
        with self.assertRaises(r.Skip): projects.manage(dict(args,action='restore'))
        # A sparse placeholder stands in for the native eviction receipt.
        cloud=r.CLOUD/'Room/Ableton'/item['name']
        cloud.parent.mkdir(parents=True)
        with cloud.open('xb') as f: f.truncate(len(content))
        archive.unlink()
        with self.assertRaises(r.Skip): projects.manage(dict(args,action='finish',hash='bad'))
        self.assertTrue(sample.exists())
        self.assertTrue(projects.manage(dict(args,action='finish'))['released'])
        self.assertFalse(source.exists())
        archive.write_bytes(content+b'corrupt')
        with self.assertRaises(r.Skip): projects.manage(dict(args,action='restore'))
        self.assertFalse(source.exists())
        archive.write_bytes(content)
        self.assertTrue(projects.manage(dict(args,action='restore'))['restored'])
        self.assertEqual(expected,projects.tree(source))
        self.assertFalse(archive.exists())


if __name__=='__main__':
    unittest.main()
