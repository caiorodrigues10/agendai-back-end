import webpush from "web-push";

let validated: { publicKey: string; privateKey: string; subject: string } | undefined;

export function resetPushConfigForTests() {
  validated = undefined;
}

export function readVapid() {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (validated?.publicKey === publicKey && validated.privateKey === privateKey && validated.subject === subject) {
    return validated;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    validated = { publicKey, privateKey, subject };
    return validated;
  } catch {
    return null;
  }
}

export function isPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return false;
    const host = url.hostname;
    return host === "fcm.googleapis.com" || host === "push.services.mozilla.com"
      || host.endsWith(".push.services.mozilla.com") || host === "web.push.apple.com"
      || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
  } catch {
    return false;
  }
}

export async function sendWebPush(
  device: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapidDetails: NonNullable<ReturnType<typeof readVapid>>,
  options: { TTL: number; urgency: "very-low" | "low" | "normal" | "high" },
) {
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      { ...options, vapidDetails, timeout: 10_000 },
    );
    return "sent";
  } catch (error: unknown) {
    const status = error && typeof error === "object" && "statusCode" in error ? error.statusCode : null;
    return status === 404 || status === 410 ? "expired" : "failed";
  }
}
