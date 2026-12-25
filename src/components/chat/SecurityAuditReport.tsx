import {t} from "../../i18n";
import {auditRules,type AuditReport} from "../../lib/securityAudit";
import "./SecurityAuditReport.css";

/** UI-only evidence. Message.text remains a generic status, so this report (including
 * scope-specific filenames) is never replayed into ordinary chat history or context. */
export function SecurityAuditReport({report}:{report:AuditReport&{analysis?:string}}){
  return <section className="audit-results" aria-label={t("Audit evidence")}>
    <div className="audit-summary"><strong>{t("Audit evidence")}</strong><span>{t("Findings")}: {report.findings.length}</span></div>
    {report.site?<p className="audit-hint">HTTP {report.site.status} · {t("TLS certificate validated")}{report.site.redirectBlocked&&" · "+t("Redirect not followed")}</p>:<p className="audit-hint">{t("Files examined")}: {report.filesExamined} · {t("Dependency manifests")}: {report.manifests} · {(report.bytesRead/1024).toFixed(1)} KiB</p>}
    {report.site&&!(report.site.status>=200&&report.site.status<300)&&<p className="audit-hint">{t("Non-success HEAD response; no security-header conclusions were made.")}</p>}
    {report.truncated&&<p className="audit-hint">{t("Review was bounded by file, time or result limits.")}</p>}
    {!report.findings.length&&<p className="audit-hint">{t("No findings in the reviewed checks. This is not proof of security.")}</p>}
    {report.findings.map(f=>{const rule=auditRules[f.rule];return <article className="audit-finding" key={f.id}><div><code>{f.id}</code><span className={"audit-severity "+f.severity}>{t(f.severity)}</span><span className="audit-hint">{t("Confidence")}: {t(f.confidence)}</span></div><h3>{t(rule?.label??f.rule)}</h3><code className="audit-source">{f.source==="HTTPS response"?t(f.source):f.source}{f.line?":"+f.line:""}</code><p>{t(rule?.impact??"")}</p><p><strong>{t("Recommendation")}:</strong> {t(rule?.remediation??"")}</p></article>})}
    <p className="audit-hint">{t("Limited static checks only. No execution, exploitation, dependency advisory lookup or comprehensive security guarantee.")}</p>
    {report.analysis&&<div className="audit-analysis"><h3>{t("Model analysis")}</h3><div className="audit-model-output">{report.analysis}</div></div>}
  </section>;
}
