import {savedImagePath} from './saved-images.mjs';
import path from 'node:path';
import { open, realpath } from 'node:fs/promises';

const within = (root, file) => {
    const relative = path.relative(root, file);
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
};
async function boundedRead(file) {
    const handle = await open(file, 'r');
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 8 * 1024 * 1024) throw Error('Word image must be a regular file up to 8 MiB.');
        const bytes = Buffer.alloc(info.size + 1);
        let bytesRead = 0;
        while (bytesRead < bytes.length) {
            const result = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
            if (!result.bytesRead) break;
            bytesRead += result.bytesRead;
        }
        if (bytesRead !== info.size) throw Error('Word image changed while reading.');
        return bytes.subarray(0, bytesRead);
    } finally { await handle.close(); }
}
// Snapshot only explicitly referenced project images; never fetch remote resources.
// An edit reuses the previous artifact's snapshot, even if the source was removed.
export async function prepareWordImages(items, input, original) {
    const figures = items.filter(item => item.kind === 'image');
    if (input.restrictedScope === true && figures.some(item => {
        if(original?.images?.some(image=>image.source===item.source))return false;
        if(!item.source.startsWith('cosmocode-image:'))return true;
        try{return !(input.allowedImageIds??[]).includes(decodeURIComponent(item.source.slice('cosmocode-image:'.length)));}catch{return true;}
    })) throw Error('An image is unavailable in this restricted scope. Use only an exact permitted saved image or create a text-only document.');
    if (figures.length > 24) throw Error('Word supports at most 24 images per document.');
    const assets = [], loaded = new Map();
    let total = 0;
    for (const item of figures) {
        if (!item.alt.trim() || item.alt.length > 2000 || item.caption.length > 300) throw Error('Word images require alternative text up to 2000 characters and an optional caption up to 300 characters.');
        let asset = loaded.get(item.source);
        if (!asset) {
            const saved = original?.images?.find(image => image.source === item.source);
            let file;
            if (saved) {
                if (!/^image-\d+\.(png|jpg)$/.test(saved.file)) throw Error('Invalid saved Word image.');
                const base = await realpath(path.join(input.documentDir, original.id));
                file = await realpath(path.join(base, 'images', saved.file));
                if (!within(base, file)) throw Error('Saved Word image is outside document storage.');
            } else if(item.source.startsWith("cosmocode-image:")) {
                file=await savedImagePath(input,item.source);
            } else {
                const source = decodeURIComponent(item.source);
                if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\\\\)/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) throw Error('Word images require local project paths; URLs and data URIs are not supported.');
                if (!input.config.files) throw Error('Project file access is required to insert a new local Word image.');
                const roots = await Promise.all((input.projectRoots ?? input.roots ?? []).map(root => realpath(root)));
                if (!roots.length) throw Error('Choose a project folder containing the Word image.');
                file = await realpath(path.resolve(roots[0], source));
                if (!roots.some(root => within(root, file))) throw Error('Word image is outside the project folders.');
            }
            const data = await boundedRead(file);
            total += data.length;
            if (total > 16 * 1024 * 1024) throw Error('Combined Word image data exceeds 16 MiB.');
            const png = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
            const jpg = data[0] === 255 && data[1] === 216 && data[2] === 255;
            if (!png && !jpg) throw Error('Word images support PNG and JPEG only.');
            const { imageSize } = await import('image-size');
            const size = imageSize(data);
            if (!(size.width > 0 && size.height > 0) || size.width * size.height > 40000000) throw Error('Word image dimensions exceed 40 megapixels.');
            asset = { source: item.source, file: `image-${assets.length + 1}.${png ? 'png' : 'jpg'}`, type: png ? 'png' : 'jpg', width: size.width, height: size.height, data };
            assets.push(asset); loaded.set(item.source, asset);
        }
        Object.assign(item, { image: asset });
    }
    return assets;
}
