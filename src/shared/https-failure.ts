const dnsFailures = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]);
const certificateFailures = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export function httpsFailureCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error) || typeof error.code !== "string") return;
  const { code } = error;
  if (dnsFailures.has(code)) return "HTTP_DNS_FAILED";
  if (certificateFailures.has(code) || /^(?:ERR_TLS_|ERR_SSL_)[A-Z0-9_]+$/u.test(code)) return "HTTP_TLS_FAILED";
  if (code === "ETIMEDOUT") return "HTTP_TIMEOUT";
}

const connectionFailureMessages: Record<string, string> = {
  HTTP_ADDRESS_REJECTED: "未找到可用的服务公网地址，请检查 DNS 或网络代理",
  HTTP_DNS_FAILED: "无法解析服务域名，请检查 DNS 或网络代理",
  HTTP_TLS_FAILED: "服务 HTTPS 校验失败，请检查系统时间和网络代理",
  HTTP_CONNECT_TIMEOUT: "连接服务超时，请检查网络后重试",
};

export function httpsConnectionFailureMessage(code?: string | null) {
  if (code && Object.hasOwn(connectionFailureMessages, code)) return connectionFailureMessages[code];
}
