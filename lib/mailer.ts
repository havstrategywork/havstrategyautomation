// The one place that builds the outgoing-mail connection (M1, guidelines, script and deadline emails).
// SMTP_HOST set -> that SMTP server (Hostinger: smtp.hostinger.com, port 465); otherwise the old Gmail app-password setup.
import nodemailer from "nodemailer";

export function mailer() {
  const host = process.env.SMTP_HOST;
  if (host) {
    const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS, port = Number(process.env.SMTP_PORT ?? 465);
    if (!user || !pass) throw new Error("SMTP_USER / SMTP_PASS are not set");
    return { user, mail: nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } }) };
  }
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("set SMTP_HOST/SMTP_USER/SMTP_PASS (or GMAIL_USER/GMAIL_APP_PASSWORD) to send email");
  return { user, mail: nodemailer.createTransport({ service: "gmail", auth: { user, pass } }) };
}
