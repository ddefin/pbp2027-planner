import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteAllNotifications,
  deleteNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from "../api/notifications";

// Rafraîchi au montage puis toutes les POLL_INTERVAL_MS : pas de WebSocket dédié
// pour quelque chose d'aussi occasionnel qu'un changement de statut BRM — un
// polling discret suffit, la messagerie (plus fréquente) a déjà le WebSocket.
const POLL_INTERVAL_MS = 60_000;
// Délai pendant lequel « Annuler » reste possible après avoir effacé une notification.
// 10 s : le temps d'entendre le message et d'atteindre le bouton avec un lecteur d'écran.
const UNDO_MS = 10_000;

export function useNotifications() {
  const [notifications, setNotifications] = useState<AppNotification[] | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  // Notification effacée mais pas encore supprimée côté serveur (annulable).
  const [pending, setPending] = useState<{ item: AppNotification; index: number } | null>(null);
  const pendingRef = useRef<{ item: AppNotification; timer: ReturnType<typeof setTimeout> } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await listNotifications();
      const hidden = pendingRef.current?.item.id;
      setNotifications(res.notifications.filter((n) => n.id !== hidden));
      setUnreadCount(res.unreadCount - (pendingRef.current && !pendingRef.current.item.read ? 1 : 0));
    } catch {
      // Silencieux : la cloche de notification n'est pas une fonctionnalité
      // critique, une erreur réseau ponctuelle ne doit pas s'afficher partout.
    }
  }, []);

  // Supprime pour de bon la notification en attente (fin du délai, ou nouvelle suppression).
  const flush = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingRef.current = null;
    setPending(null);
    deleteNotification(p.item.id).catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_INTERVAL_MS);
    return () => {
      clearInterval(id);
      flush();
    };
  }, [refresh, flush]);

  const markRead = useCallback(async (id: string) => {
    setNotifications((prev) => (prev ?? []).map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnreadCount((prev) => Math.max(0, prev - 1));
    try {
      await markNotificationRead(id);
    } catch {
      await refresh();
    }
  }, [refresh]);

  const markAllRead = useCallback(async () => {
    setNotifications((prev) => (prev ?? []).map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
    try {
      await markAllNotificationsRead();
    } catch {
      await refresh();
    }
  }, [refresh]);

  const dismiss = useCallback(
    (item: AppNotification) => {
      flush();
      const list = notifications ?? [];
      setPending({ item, index: Math.max(0, list.findIndex((n) => n.id === item.id)) });
      setNotifications(list.filter((n) => n.id !== item.id));
      if (!item.read) setUnreadCount((c) => Math.max(0, c - 1));
      pendingRef.current = { item, timer: setTimeout(flush, UNDO_MS) };
    },
    [flush, notifications],
  );

  const undo = useCallback(() => {
    const p = pendingRef.current;
    if (!p || !pending) return;
    clearTimeout(p.timer);
    pendingRef.current = null;
    const { item, index } = pending;
    setNotifications((prev) => {
      const list = [...(prev ?? [])];
      list.splice(Math.min(index, list.length), 0, item);
      return list;
    });
    if (!item.read) setUnreadCount((c) => c + 1);
    setPending(null);
  }, [pending]);

  const clearAll = useCallback(async () => {
    if (pendingRef.current) {
      clearTimeout(pendingRef.current.timer);
      pendingRef.current = null;
      setPending(null);
    }
    setNotifications([]);
    setUnreadCount(0);
    try {
      await deleteAllNotifications();
    } catch {
      await refresh();
    }
  }, [refresh]);

  return { notifications, unreadCount, refresh, markRead, markAllRead, dismiss, undo, pending: pending?.item ?? null, clearAll };
}
