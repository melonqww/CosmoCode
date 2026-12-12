import { prepareWordImages } from './word-assets.mjs';
// Reuse the same bounded local-file snapshot policy as Word, including edit
// snapshots, realpath containment, signatures and decoded pixel limits.
export async function preparePresentationImages(slides, input, original) {
    const figures = slides.filter(slide => slide.layout === 'image').map(slide => ({ kind: 'image', caption: '', ...slide.image }));
    try {
        const assets = await prepareWordImages(figures, input, original);
        let index = 0;
        for (const slide of slides)
            if (slide.layout === 'image')
                slide.imageAsset = figures[index++].image;
        return assets;
    }
    catch (error) {
        throw Error(error.message.replaceAll('Word', 'Presentation'));
    }
}
