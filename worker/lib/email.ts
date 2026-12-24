export interface AccessRequestEmailParams {
  projectTitle: string;
  projectSlug: string;
  pinCode: string;
  requesterEmail: string;
  note: string;
  requestedPath: string;
  requestOrigin?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function sendAccessRequestEmail(
  env: Env,
  params: AccessRequestEmailParams,
): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const to = env.AUTHOR_EMAIL;
  const from = env.SENDER_EMAIL;
  if (!to || !from || !env.EMAIL) {
    return { sent: false, error: "email_binding_not_configured" };
  }

  const origin = (env.APP_ORIGIN || params.requestOrigin || "").replace(/\/+$/, "");
  const cleanPath = params.requestedPath.startsWith("/p/")
    ? params.requestedPath
    : `/p/${params.projectSlug}`;
  const shareUrl = origin ? `${origin}${cleanPath}` : cleanPath;
  if (!origin) {
    console.warn(
      JSON.stringify({
        event: "email_missing_origin",
        projectSlug: params.projectSlug,
      }),
    );
  }

  const replySubject = encodeURIComponent(`[DraftDrop] ${params.projectTitle} 访问码`);
  const replyBody = encodeURIComponent(
    `你好，\n\n这是「${params.projectTitle}」的访问链接与 4 位访问码：\n链接：${shareUrl}\n访问码（PIN）：${params.pinCode}\n`,
  );
  const mailtoUrl = `mailto:${encodeURIComponent(params.requesterEmail)}?subject=${replySubject}&body=${replyBody}`;

  const subject = `[DraftDrop] 访问申请：${params.projectTitle} (${params.requesterEmail})`;
  const text = [
    `有访客申请查看你的 DraftDrop 项目：`,
    ``,
    `项目：${params.projectTitle} (${params.projectSlug})`,
    `访问链接：${shareUrl}`,
    `当前 4 位 PIN：${params.pinCode}`,
    `申请邮箱：${params.requesterEmail}`,
    `备注：${params.note || "（无）"}`,
    ``,
    `可直接回复本邮件（Reply-To 已设为申请者邮箱），或点击下方链接发送 PIN：`,
    mailtoUrl,
  ].join("\n");

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;line-height:1.6;color:#16181c;max-width:560px">
      <h2 style="margin:0 0 12px;font-size:18px">DraftDrop 项目访问申请</h2>
      <p style="margin:0 0 14px;color:#5a606a">有访客请求查看你的设计稿项目：</p>
      <table style="border-collapse:collapse;width:100%;margin-bottom:16px;font-size:14px">
        <tr><td style="padding:6px 0;color:#5a606a;width:96px">项目</td><td style="padding:6px 0;font-weight:600">${escapeHtml(params.projectTitle)} (${escapeHtml(params.projectSlug)})</td></tr>
        <tr><td style="padding:6px 0;color:#5a606a">申请邮箱</td><td style="padding:6px 0">${escapeHtml(params.requesterEmail)}</td></tr>
        <tr><td style="padding:6px 0;color:#5a606a">备注</td><td style="padding:6px 0">${escapeHtml(params.note || "（无）")}</td></tr>
        <tr><td style="padding:6px 0;color:#5a606a">目标链接</td><td style="padding:6px 0"><a href="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</a></td></tr>
        <tr><td style="padding:6px 0;color:#5a606a">当前 PIN</td><td style="padding:6px 0;font-family:monospace;font-size:16px;font-weight:700;letter-spacing:0.15em">${escapeHtml(params.pinCode)}</td></tr>
      </table>
      <p style="margin:0">
        <a href="${escapeHtml(mailtoUrl)}" style="display:inline-block;padding:10px 16px;background:#16181c;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600">一键回复发送 PIN</a>
      </p>
    </div>
  `;

  try {
    const res = await env.EMAIL.send({
      from: { email: from, name: "DraftDrop" },
      to,
      replyTo: params.requesterEmail,
      subject,
      text,
      html,
    });
    return { sent: true, messageId: res.messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      JSON.stringify({
        event: "email_send_failed",
        projectSlug: params.projectSlug,
        error: message,
      }),
    );
    return { sent: false, error: message };
  }
}
