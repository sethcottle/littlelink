export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cookieHeader = request.headers.get("Cookie") || "";
    const sessionToken = getCookie(cookieHeader, "ll_session");

    // 1. Check if visitor already has a valid session cookie
    if (sessionToken) {
      const validEmail = await env.AUTH_KV.get(`session:${sessionToken}`);
      if (validEmail) {
        return env.ASSETS.fetch(request); // Serve LittleLink!
      }
    }

    // 2. Handle one-click admin approval link from your email
    if (url.pathname === "/approve" && request.method === "GET") {
      const email = (url.searchParams.get("email") || "").toLowerCase().trim();
      const key = url.searchParams.get("key");

      if (key !== env.ADMIN_APPROVE_SECRET || !email) {
        return new Response("Invalid approval link.", { status: 403 });
      }

      await env.AUTH_KV.put(`approved:${email}`, "true");
      await env.AUTH_KV.delete(`pending:${email}`);

      // Notify the user they are approved
      await sendEmail(env, {
        to: email,
        subject: "Your LittleLink access is approved!",
        body: `Your invite request was approved. Visit ${url.origin} and enter your email to receive a login PIN.`
      });

      return new Response(`Approved ${email}! They have been notified.`, {
        headers: { "Content-Type": "text/plain" }
      });
    }

    // 3. Handle form submissions (Email check / Invite request OR PIN verification)
    if (request.method === "POST") {
      const formData = await request.formData();
      const action = formData.get("action");

      if (action === "check_email") {
        const email = (formData.get("email") || "").toLowerCase().trim();
        if (!email || !email.includes("@")) {
          return htmlPage("Please enter a valid email address.", showEmailForm());
        }

        const isApproved = await env.AUTH_KV.get(`approved:${email}`);

        if (isApproved) {
          // Generate 6-digit PIN valid for 10 minutes (600 seconds)
          const pin = Math.floor(100000 + Math.random() * 900000).toString();
          await env.AUTH_KV.put(`pin:${email}`, pin, { expirationTtl: 600 });

          await sendEmail(env, {
            to: email,
            subject: "Your Login PIN",
            body: `Your 6-digit verification code is: ${pin}\n\nThis code expires in 10 minutes.`
          });

          return htmlPage(`We sent a 6-digit PIN to ${email}.`, showPinForm(email));
        } else {
          // Save pending invite & notify your Gmail/Outlook
          await env.AUTH_KV.put(`pending:${email}`, new Date().toISOString());
          const approveLink = `${url.origin}/approve?email=${encodeURIComponent(email)}&key=${encodeURIComponent(env.ADMIN_APPROVE_SECRET)}`;

          await sendEmail(env, {
            to: env.ADMIN_EMAIL,
            subject: `Invite Request: ${email}`,
            body: `${email} requested access to your LittleLink page.\n\nClick here to approve them immediately:\n${approveLink}`
          });

          return htmlPage("Invite request sent! You will receive an email once approved.", "");
        }
      }

      if (action === "verify_pin") {
        const email = (formData.get("email") || "").toLowerCase().trim();
        const pin = (formData.get("pin") || "").trim();
        const savedPin = await env.AUTH_KV.get(`pin:${email}`);

        if (savedPin && savedPin === pin) {
          await env.AUTH_KV.delete(`pin:${email}`);
          const newSession = crypto.randomUUID();
          // Session lasts 7 days (604800 seconds)
          await env.AUTH_KV.put(`session:${newSession}`, email, { expirationTtl: 604800 });

          return new Response(null, {
            status: 302,
            headers: {
              "Location": "/",
              "Set-Cookie": `ll_session=${newSession}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`
            }
          });
        }
        return htmlPage("Invalid or expired PIN. Please try again.", showPinForm(email));
      }
    }

    // 4. Default: Show login / invite request screen
    return htmlPage("Private Links - Enter your email to continue or request an invite.", showEmailForm());
  }
};
async function sendEmail(env, { to, subject, body }) {
  if (!env.GAS_WEBHOOK_URL) {
    throw new Error("GAS_WEBHOOK_URL secret is not set in Cloudflare Worker settings.");
  }

  const res = await fetch(env.GAS_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: env.GAS_SECRET_TOKEN,
      to,
      subject,
      body
    })
  });

  if (!res.ok) {
    throw new Error(`Google Apps Script error: ${res.status}`);
  }
}

function getCookie(header, name) {
  const match = header.match(new RegExp(`(^| )${name}=([^;]+)`));
  return match ? match[2] : null;
}

function showEmailForm() {
  return `
    <form method="POST">
      <input type="hidden" name="action" value="check_email" />
      <input type="email" name="email" placeholder="you@example.com" required style="padding:10px;width:250px;" />
      <button type="submit" style="padding:10px 16px;">Continue</button>
    </form>
  `;
}

function showPinForm(email) {
  return `
    <form method="POST">
      <input type="hidden" name="action" value="verify_pin" />
      <input type="hidden" name="email" value="${email}" />
      <input type="text" name="pin" placeholder="6-digit PIN" required maxlength="6" style="padding:10px;width:150px;" />
      <button type="submit" style="padding:10px 16px;">Verify PIN</button>
    </form>
  `;
}

function htmlPage(message, formHtml) {
  return new Response(`<!DOCTYPE html>
    <html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Private Access</title></head>
    <body style="font-family:sans-serif;max-width:420px;margin:80px auto;padding:20px;text-align:center;">
      <p>${message}</p>${formHtml}
    </body></html>`, { headers: { "Content-Type": "text/html" } });
}
