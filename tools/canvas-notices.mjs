import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Offline verification of the pinned upstream-binary and notice inventory.
// Source-derived coverage is conservative; this is not a linker SBOM or legal clearance.
export async function verifyCanvasNotices(adapterRoot = 'src-tauri/resources/adapters') {
  const inventory = JSON.parse(await readFile('legal/canvas/inventory.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const packageName = '@napi-rs/canvas-win32-x64-msvc';
  const pinned = lock.packages['node_modules/' + packageName];
  const wrapper = lock.packages['node_modules/@napi-rs/canvas'];
  if (inventory.package !== packageName || inventory.version !== pinned?.version ||
      wrapper?.version !== inventory.version ||
      inventory.archive.integrity !== pinned.integrity || inventory.archive.tarball !== pinned.resolved) {
    throw Error('Canvas version/integrity changed; refresh its source and notice inventory.');
  }
  if (inventory.unresolved.length) throw Error('Canvas has unresolved notice records.');
  const legalRoot = path.resolve('legal');
  async function check(record) {
    const file = path.resolve(legalRoot, record.file);
    if (!file.startsWith(legalRoot + path.sep)) throw Error('Invalid canvas notice path.');
    if (sha(await readFile(file)) !== record.sha256) throw Error('Canvas notice hash mismatch: ' + record.file);
  }
  for (const record of inventory.sourceEvidence) await check(record);
  for (const component of inventory.components) {
    if (!component.notices.length) throw Error('Canvas component has no notices: ' + component.name);
    for (const record of component.notices) await check(record);
    if (/MPL/.test(component.license ?? '') && !component.sourceBundle) {
      throw Error('Canvas MPL component has no source archive: ' + component.name);
    }
    if (component.sourceBundle) {
      await check(component.sourceBundle);
      if (component.sourceBundle.sha256 !== component.crateSha256) throw Error('Canvas source archive differs from Cargo.lock.');
    }
  }
  const cargo = await readFile('legal/canvas/evidence/canvas/Cargo.lock', 'utf8');
  const packages = cargo.split('[[package]]').slice(1).filter(block => /^source = /m.test(block));
  if (inventory.components.filter(c => c.name.startsWith('rust:')).length !== packages.length) {
    throw Error('Incomplete canvas Cargo.lock coverage.');
  }
  for (const block of packages) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    const checksum = block.match(/^checksum = "([^"]+)"/m)?.[1];
    if (!inventory.components.some(c => c.name === 'rust:' + name && c.version === version && c.crateSha256 === checksum)) {
      throw Error('Missing canvas Cargo.lock package: ' + name);
    }
  }
  const artifacts = [];
  for (const record of inventory.artifacts) {
    for (const root of ['.', adapterRoot]) {
      if (sha(await readFile(path.join(root, record.file))) !== record.sha256) {
        throw Error('Canvas binary differs from verified npm archive: ' + root + '/' + record.file);
      }
    }
    artifacts.push({file: record.file, sha256: record.sha256,
      provenance: 'canvas/inventory.json', componentCount: inventory.components.length});
  }
  return {artifacts, components: inventory.components.length,
    notices: inventory.components.reduce((sum, c) => sum + c.notices.length, 0)};
}
