export const presentationFonts = ['Arial', 'Calibri', 'Segoe UI', 'Verdana', 'Georgia', 'Tahoma'];
export const presentationTemplates = ['classic', 'editorial', 'minimal'];
// These families differ in glyph widths. Layout uses a conservative common
// envelope; viewers can substitute fonts when the selected family is absent.
export function presentationStyle(design = {}) {
    const font = design.font ?? 'Arial', template = design.template ?? 'classic';
    if (!presentationFonts.includes(font))
        throw Error('Unsupported presentation font.');
    if (!presentationTemplates.includes(template))
        throw Error('Unsupported presentation template.');
    return { font, template };
}
export function contrastInk(hex) {
    const rgb = hex.match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    const light = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    return (light + .05) / .05 > 1.05 / (light + .05) ? '111827' : 'FFFFFF';
}
