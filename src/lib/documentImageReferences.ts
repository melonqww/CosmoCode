/** Resolve only exact saved IDs belonging to this chat; project paths stay unchanged. */
export function documentImageReferences(args: Record<string, unknown>, images: {id: string}[]): Record<string, unknown> {
  const known = new Set(images.map(image=>image.id));
  const reference = (source: string) => {
    if (known.has(source)) return "cosmocode-image:"+encodeURIComponent(source);
    if (source.startsWith("cosmocode-image:")) {
      let id: string;
      try { id=decodeURIComponent(source.slice("cosmocode-image:".length)); }
      catch { throw Error("Invalid saved image reference. Use an exact imageId from this chat."); }
      if (!known.has(id)) throw Error("Saved image is not part of this chat. Copy one of these exact references without adding text or encoding it again: "+JSON.stringify(images.slice(-20).map(image=>"cosmocode-image:"+encodeURIComponent(image.id))));
    }
    return source;
  };
  const next={...args};
  if (typeof args.content==="string") next.content=args.content.replace(/(!\[[^\]\n]*\]\()([^\s)]+)(?=[\s)])/g,(_all,prefix:string,source:string)=>prefix+reference(source));
  if (Array.isArray(args.slides)) next.slides=args.slides.map(slide=>{
    if (!slide || typeof slide!=="object" || !slide.image || typeof slide.image.source!=="string") return slide;
    return {...slide,image:{...slide.image,source:reference(slide.image.source)}};
  });
  return next;
}
