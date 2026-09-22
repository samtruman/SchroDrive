import * as fsp from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { registry } from '../providers';
import { config } from '../core/config';
import { webDavRelativeFilePath } from './webdavBridge';

const root = '/mnt/schrodrive/alldebrid/__all__';
const video = (p: string) => /\.(mkv|mp4|avi|mov|m4v|wmv|flv|webm|mpg|mpeg|m2ts|ts|iso)$/i.test(p);
const run = promisify(execFile);
function compare(label: string, expected: Map<string, number>, actual: Map<string, number>) {
  const missing = [...expected.keys()].filter(p => !actual.has(p));
  const extra = [...actual.keys()].filter(p => !expected.has(p));
  const sizes = [...expected].filter(([p,s]) => actual.has(p) && actual.get(p) !== s).map(([p]) => p);
  if (missing.length || extra.length || sizes.length) throw new Error(`${label} mismatch: manifest=${expected.size} discovery=${actual.size} missing=${missing.length} extra=${extra.length} sizeMismatch=${sizes.length}; examples=${JSON.stringify({missing:missing.slice(0,3),extra:extra.slice(0,3),sizes:sizes.slice(0,3)})}`);
}
export async function validationMountPrecheck(): Promise<string[]> {
  if (process.env.CINECIRCLE_VALIDATION_PRECHECK !== 'required' || config.mountBase !== '/mnt/schrodrive' || config.organizedBase !== '/mnt/schrodrive/organized' || config.providers.join(',') !== 'alldebrid') throw new Error('Validation mount precheck scope/configuration invalid; organizer blocked');
  const mounts = await fsp.readFile('/proc/self/mountinfo','utf8');
  if (!mounts.split('\n').some(l => l.includes(' /mnt/schrodrive/alldebrid ') && l.includes(' - fuse.rclone '))) throw new Error('Validation FUSE mount not ready; organizer blocked');
  const provider = registry.get('alldebrid');
  if (!provider) throw new Error('AllDebrid provider unavailable');
  const dirs = await provider.fetchDirectories();
  if (!dirs.length || dirs.some(d => !d.files.length)) throw new Error('API manifest empty or incomplete; organizer blocked');
  const manifest = new Map<string,number>();
  for (const d of dirs) for (const f of d.files) {
    const p = path.join(root,d.name,webDavRelativeFilePath(d.name,f.name));
    if (!p.startsWith(root+'/') || manifest.has(p)) throw new Error('Unsafe or duplicate manifest path; organizer blocked');
    manifest.set(p,f.size);
  }
  // A fresh remote traversal bypasses FUSE's directory/attribute cache.
  const { stdout } = await run(config.rclonePath,['lsjson','alldebrid:__all__','--recursive','--files-only','--config','/tmp/schrodrive/rclone.conf','--contimeout','10s','--timeout','30s','--retries','3','--low-level-retries','3'],{timeout:180000,maxBuffer:16*1024*1024});
  const remote = new Map<string,number>((JSON.parse(stdout) as Array<{Path:string;Size:number}>).map(f => [path.join(root,f.Path),f.Size]));
  compare('API/WebDAV',manifest,remote);
  const mounted = new Map<string,number>();
  async function walk(p: string) {
    for (const e of await fsp.readdir(p,{withFileTypes:true})) {
      const q=path.join(p,e.name);
      if(e.isDirectory()) await walk(q);
      else if(e.isFile()) mounted.set(q,(await fsp.stat(q)).size);
      else throw new Error(`Unexpected entry in validation source: ${q}`);
    }
  }
  await walk(root);
  compare('API/FUSE',manifest,mounted);
  const videos=[...manifest.keys()].filter(video).sort();
  const report={time:new Date().toISOString(),scope:'cinecircle stack 77',directories:dirs.length,manifestFiles:manifest.size,manifestVideos:videos.length,webdavFiles:remote.size,webdavVideos:[...remote.keys()].filter(video).length,fuseFiles:mounted.size,fuseVideos:[...mounted.keys()].filter(video).length};
  await fsp.writeFile('/data/validation-mount-precheck.json',JSON.stringify(report,null,2));
  console.log('[validation-mount-precheck] passed',report);
  return videos;
}
export function validateOrganizerDiscovery(expected: string[], actual: string[]) {
  compare('Manifest/organizer',new Map(expected.map(p=>[p,0])),new Map(actual.map(p=>[p,0])));
  if(new Set(actual).size !== actual.length) throw new Error('Duplicate organizer discovery; organizer blocked');
}
