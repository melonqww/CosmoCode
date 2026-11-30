import { useTranslation } from "react-i18next";
import "./CatalogUpdateDot.css";
export function CatalogUpdateDot() {
  const { t } = useTranslation();
  return <span className="catalog-update-dot" role="img" aria-label={t("Новое обновление")} />;
}
