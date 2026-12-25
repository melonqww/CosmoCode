import { modelBillions } from "./modelCatalog";
import type { InferenceMessage } from "./localInference";

export type AuditFinding = {id:string;rule:string;severity:"info"|"low"|"medium"|"high";confidence:"medium"|"high";source:string;line?:number|null};
export type AuditSite = {status:number;tlsValidated:boolean;redirectBlocked:boolean;html:boolean;hsts:boolean;nosniff:boolean;csp:boolean;frameProtection:boolean;cookiesWithoutSecure:number;cookiesWithoutHttpOnly:number};
export type AuditReport = {filesExamined:number;bytesRead:number;manifests:number;truncated:boolean;findings:AuditFinding[];site?:AuditSite|null};
export type AuditTarget = {kind:"project";root:string}|{kind:"testEnvironment";environmentId:string}|{kind:"site";url:string};
export const auditRules:Record<string,{label:string;impact:string;remediation:string}>={
  secret_file_presence:{label:"Sensitive-looking file is present",impact:"Presence only; the file was not read and exposure has not been established.",remediation:"Keep credentials outside shared source and verify the file is ignored and protected."},
  private_key_marker:{label:"Private key marker in source",impact:"A private-key marker may indicate embedded sensitive material; validity was not tested.",remediation:"Review the source locally. If a real key was exposed, remove it and rotate it."},
  literal_secret:{label:"Possible literal credential",impact:"A credential-like assignment may expose sensitive data; no value was retained or tested.",remediation:"Review this line locally and move genuine credentials to a protected secret store."},
  tls_validation_disabled:{label:"TLS certificate validation may be disabled",impact:"If used at runtime, disabled validation may undermine server authentication.",remediation:"Require certificate validation and use a trusted CA or explicitly managed test certificate."},
  shell_execution_review:{label:"Shell invocation needs review",impact:"Passing untrusted data to a shell can create command injection risk; reachability was not established.",remediation:"Use typed executable arguments and avoid shell interpolation."},
  cors_wildcard_review:{label:"Wildcard CORS configuration needs review",impact:"A broad origin policy may allow unintended cross-origin reads, depending on endpoint behavior.",remediation:"Review which origins actually require access and apply a narrow allowlist where appropriate."},
  dependency_lock_missing:{label:"Dependency lockfile not observed",impact:"Dependency resolution may vary between installations; no vulnerability database was queried.",remediation:"Review the package manager workflow and commit an appropriate lockfile where applicable."},
  dependency_floating:{label:"Floating dependency version",impact:"Unpinned dependency versions may harm reproducibility; this does not establish a vulnerable package.",remediation:"Use reproducible constraints and review updates deliberately."},
  hsts_missing:{label:"Effective HSTS header not observed",impact:"This HTTPS response did not declare a positive HSTS max-age.",remediation:"Review HTTPS deployment and enable HSTS when safe for the domain."},
  nosniff_missing:{label:"nosniff header not observed",impact:"This response does not explicitly prohibit MIME-type sniffing.",remediation:"Set correct Content-Type values and X-Content-Type-Options: nosniff where appropriate."},
  csp_missing:{label:"Content Security Policy not observed",impact:"This HTML response lacks an enforced CSP header; no injection vulnerability was tested.",remediation:"Develop and validate a suitable CSP for the application."},
  frame_protection_missing:{label:"Frame protection not observed",impact:"This HTML response does not declare recognized frame protection; applicability depends on the page.",remediation:"Review embedding needs and use CSP frame-ancestors or an appropriate X-Frame-Options policy."},
  cookie_secure_missing:{label:"Secure cookie attribute not observed",impact:"At least one cookie lacks Secure; its purpose and sensitivity are unknown.",remediation:"Review cookie purpose and apply Secure to sensitive HTTPS cookies."},
  cookie_http_only_missing:{label:"HttpOnly cookie attribute not observed",impact:"At least one cookie lacks HttpOnly; it may intentionally be accessible to scripts.",remediation:"Apply HttpOnly to session or other sensitive cookies where script access is unnecessary."},
};
export function buildAuditAnalysisMessages(evidence:unknown,profile:string,language:string):InferenceMessage[]{
  const compact=modelBillions(profile)>0&&modelBillions(profile)<=4;
  const data=evidence as {findings?:AuditFinding[];site?:AuditSite;truncated?:boolean};
  const findings=Array.isArray(data?.findings)?data.findings.slice(0,compact?12:24).map(({id,rule,severity,confidence,line})=>({id,rule,severity,confidence,line,...auditRules[rule]})):[];
  // Only the native redacted evidence and constant rule descriptions. Do not append chat history,
  // paths, URLs, attachments, system skills, tool schemas or any other private sources.
  return [
    {role:"system",content:"You are a defensive security review assistant. Analyze only the provided bounded findings. Cite finding IDs. Do not invent evidence, declare exploitability, provide attack steps, request secrets, run tools, or claim that the application is secure. Distinguish observed signals from possible impact. "+(compact?"Give up to three short priorities and fixes.":"Give concise prioritized evidence-based remediation. Summarize uncertainty and remaining coverage gaps; do not repeat the full finding fields.")+" Answer in "+(language==="ru"?"Russian.":"English.")},
    {role:"user",content:JSON.stringify({findings,site:data?.site??null,limitedCoverage:!!data?.truncated||findings.length!==(data?.findings?.length??0),totalFindings:data?.findings?.length??0})}
  ];
}
