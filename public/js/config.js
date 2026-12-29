// 邮箱域名固定为 mail.pctag.cn（网页域名与邮箱域拆分，a-20261228-01）
// mailExpireMinutes 需与后端 config.json 的 MAIL_EXPIRE_MINUTES 保持一致（前端倒计时用）
var serverConfig = {
  domain: "mail.pctag.cn",
  mailExpireMinutes: 60
};

// 获取邮箱域名
function getEmailDomain() {
  return serverConfig.domain;
}
