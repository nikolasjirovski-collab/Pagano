import webpush from 'web-push';
import { prisma } from './prisma.js';

const publicKey = process.env.VAPID_PUBLIC_KEY || '';
const privateKey = process.env.VAPID_PRIVATE_KEY || '';
const subject = process.env.VAPID_SUBJECT || 'mailto:ops@example.com';

if (publicKey && privateKey) {
  webpush.setVapidDetails(subject, publicKey, privateKey);
}

export function hasPushConfig() {
  return Boolean(publicKey && privateKey);
}

export function getPublicVapidKey() {
  return publicKey;
}

export async function sendPushNotification(userId, payload) {
  if (!hasPushConfig()) return { delivered: false, reason: 'missing_vapid' };
  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subscriptions.length === 0) return { delivered: false, reason: 'no_subscriptions' };

  let sent = 0;
  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth }
      }, JSON.stringify(payload));
      sent += 1;
      await prisma.pushSubscription.update({ where: { endpoint: subscription.endpoint }, data: { lastUsedAt: new Date() } });
    } catch (error) {
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        await prisma.pushSubscription.deleteMany({ where: { endpoint: subscription.endpoint } });
      } else {
        console.error('push send failed', error);
      }
    }
  }
  return { delivered: sent > 0, sent };
}
