"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.validationMountPrecheck = validationMountPrecheck;
exports.validateOrganizerDiscovery = validateOrganizerDiscovery;
const fsp = __importStar(require("fs/promises"));
const path = __importStar(require("path"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const providers_1 = require("../providers");
const config_1 = require("../core/config");
const webdavBridge_1 = require("./webdavBridge");
const root = '/mnt/schrodrive/alldebrid/__all__';
const video = (p) => /\.(mkv|mp4|avi|mov|m4v|wmv|flv|webm|mpg|mpeg|m2ts|ts|iso)$/i.test(p);
const run = (0, util_1.promisify)(child_process_1.execFile);
function compare(label, expected, actual) {
    const missing = [...expected.keys()].filter(p => !actual.has(p));
    const extra = [...actual.keys()].filter(p => !expected.has(p));
    const sizes = [...expected].filter(([p, s]) => actual.has(p) && actual.get(p) !== s).map(([p]) => p);
    if (missing.length || extra.length || sizes.length)
        throw new Error(`${label} mismatch: manifest=${expected.size} discovery=${actual.size} missing=${missing.length} extra=${extra.length} sizeMismatch=${sizes.length}; examples=${JSON.stringify({ missing: missing.slice(0, 3), extra: extra.slice(0, 3), sizes: sizes.slice(0, 3) })}`);
}
async function validationMountPrecheck() {
    if (process.env.CINECIRCLE_VALIDATION_PRECHECK !== 'required' || config_1.config.mountBase !== '/mnt/schrodrive' || config_1.config.organizedBase !== '/mnt/schrodrive/organized' || config_1.config.providers.join(',') !== 'alldebrid')
        throw new Error('Validation mount precheck scope/configuration invalid; organizer blocked');
    const mounts = await fsp.readFile('/proc/self/mountinfo', 'utf8');
    if (!mounts.split('\n').some(l => l.includes(' /mnt/schrodrive/alldebrid ') && l.includes(' - fuse.rclone ')))
        throw new Error('Validation FUSE mount not ready; organizer blocked');
    const provider = providers_1.registry.get('alldebrid');
    if (!provider)
        throw new Error('AllDebrid provider unavailable');
    const dirs = await provider.fetchDirectories();
    if (!dirs.length || dirs.some(d => !d.files.length))
        throw new Error('API manifest empty or incomplete; organizer blocked');
    const manifest = new Map();
    for (const d of dirs)
        for (const f of d.files) {
            const p = path.join(root, d.name, (0, webdavBridge_1.webDavRelativeFilePath)(d.name, f.name));
            if (!p.startsWith(root + '/') || manifest.has(p))
                throw new Error('Unsafe or duplicate manifest path; organizer blocked');
            manifest.set(p, f.size);
        }
    // A fresh remote traversal bypasses FUSE's directory/attribute cache.
    const { stdout } = await run(config_1.config.rclonePath, ['lsjson', 'alldebrid:__all__', '--recursive', '--files-only', '--config', '/tmp/schrodrive/rclone.conf', '--contimeout', '10s', '--timeout', '30s', '--retries', '3', '--low-level-retries', '3'], { timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
    const remote = new Map(JSON.parse(stdout).map(f => [path.join(root, f.Path), f.Size]));
    compare('API/WebDAV', manifest, remote);
    const mounted = new Map();
    async function walk(p) {
        for (const e of await fsp.readdir(p, { withFileTypes: true })) {
            const q = path.join(p, e.name);
            if (e.isDirectory())
                await walk(q);
            else if (e.isFile())
                mounted.set(q, (await fsp.stat(q)).size);
            else
                throw new Error(`Unexpected entry in validation source: ${q}`);
        }
    }
    await walk(root);
    compare('API/FUSE', manifest, mounted);
    const videos = [...manifest.keys()].filter(video).sort();
    const report = { time: new Date().toISOString(), scope: 'cinecircle stack 77', directories: dirs.length, manifestFiles: manifest.size, manifestVideos: videos.length, webdavFiles: remote.size, webdavVideos: [...remote.keys()].filter(video).length, fuseFiles: mounted.size, fuseVideos: [...mounted.keys()].filter(video).length };
    await fsp.writeFile('/data/validation-mount-precheck.json', JSON.stringify(report, null, 2));
    console.log('[validation-mount-precheck] passed', report);
    return videos;
}
function validateOrganizerDiscovery(expected, actual) {
    compare('Manifest/organizer', new Map(expected.map(p => [p, 0])), new Map(actual.map(p => [p, 0])));
    if (new Set(actual).size !== actual.length)
        throw new Error('Duplicate organizer discovery; organizer blocked');
}
