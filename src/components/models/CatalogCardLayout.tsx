import type { ReactNode } from "react";
import { locale, t } from "../../i18n";
import { CatalogSelect } from "../ui/CatalogSelect";

// Keep the original text-model card's geometry and binary-size convention.
export function catalogModelSize(bytes: number): string {
  return (bytes / 1024 ** 3).toLocaleString(locale(), { maximumFractionDigits: 2 }) + " " + t("ГБ");
}

export function CatalogCardHeader({mark,title,provider,badge}:{
  mark: ReactNode; title: ReactNode; provider: ReactNode; badge?: ReactNode;
}) {
  return <>
    <div className="catalog-model-header">
      <div className="catalog-model-mark" aria-hidden="true">{mark}</div>
      <div className="catalog-model-identity"><h2>{title}</h2></div>
      {badge}
    </div>
    <p className="catalog-model-description">{provider}</p>
  </>;
}

export function CatalogCardQuantization({name,value,options,onChange}:{
  name:string;value:string;options:{value:string;label:string}[];onChange:(value:string)=>void;
}) {
  return <div className="catalog-variant">
    <span>{t("Квантование")}</span>
    <CatalogSelect label={t("Квантование {{name}}",{name})} value={value} options={options} onChange={onChange}/>
  </div>;
}

export function CatalogCardFooter({size,description,children}:{
  size:ReactNode;description:ReactNode;children:ReactNode;
}) {
  return <footer className="catalog-model-footer">
    <div className="catalog-model-size"><strong>{size}</strong><small>{description}</small></div>
    <div className="catalog-model-actions">{children}</div>
  </footer>;
}
