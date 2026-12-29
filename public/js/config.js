// ============================================================
// TempMail frontend runtime configuration (public-safe values only)
// Do NOT put passwords, secrets, or private URLs here.
//
// Override at deploy time by replacing this file (for example,
// bind-mount a deployment copy to /app/public/js/config.js) or
// edit it before building your own image.
// ============================================================
var serverConfig = window.serverConfig = {
  // Email domain used for generated addresses (e.g. "mail.example.com").
  // Empty = use the current page hostname.
  mailDomain: "",

  // Mailbox retention shown by the countdown (minutes).
  // 0 = fallback 60; keep in sync with backend MAIL_EXPIRE_MINUTES.
  mailExpireMinutes: 0,

  // Base URL for API / auth / WebSocket when served from another origin
  // (e.g. "https://mail.example.com"). Empty = same origin as the page.
  baseUrl: "",

  // Optional absolute URLs (take precedence over baseUrl + path).
  loginUrl: "",
  logoutUrl: "",
  wsUrl: "",

  // Paths used when the absolute URL above is empty.
  loginPath: "/auth/login",
  logoutPath: "/auth/logout",
  apiPath: "/api",
  wsPath: "/ws"
};

// Backward-compatible helper (prefer serverConfig.mailDomain in new code).
function getEmailDomain() {
  var cfg = window.serverConfig || {};
  return String(cfg.mailDomain || cfg.domain || (window.location ? window.location.hostname : ''));
}
