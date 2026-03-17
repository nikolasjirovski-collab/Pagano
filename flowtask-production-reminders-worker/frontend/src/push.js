function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
}

export async function ensureServiceWorker() {
  if (!('serviceWorker' in navigator)) throw new Error('Service Worker не поддерживается');
  return await navigator.serviceWorker.register('/sw.js');
}

export async function subscribeBrowserPush(publicKey) {
  if (!('PushManager' in window)) throw new Error('Push API не поддерживается');
  const registration = await ensureServiceWorker();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey)
    });
  }
  return subscription.toJSON();
}

export async function unsubscribeBrowserPush() {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration('/sw.js');
  const subscription = await registration?.pushManager.getSubscription();
  const data = subscription?.toJSON() || null;
  if (subscription) await subscription.unsubscribe();
  return data;
}
