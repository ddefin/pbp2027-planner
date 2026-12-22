import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { X } from "lucide-react";
import { useNotifications } from "../hooks/useNotifications";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function NotificationBell() {
  const { notifications, unreadCount, markRead, markAllRead, dismiss, undo, pending, clearAll } = useNotifications();
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  useEffect(() => {
    if (!open) setConfirmClear(false);
  }, [open]);

  async function handleItemClick(n: { id: string; link: string | null; read: boolean }) {
    if (!n.read) await markRead(n.id);
    setOpen(false);
    if (n.link) navigate(n.link);
  }

  return (
    <div className="notif-bell-wrap" ref={wrapRef}>
      <button
        type="button"
        className="notif-bell"
        aria-label="Notifications"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        🔔
        {unreadCount > 0 && <span className="notif-badge">{unreadCount > 9 ? "9+" : unreadCount}</span>}
      </button>
      {open && (
        <div className="notif-dropdown">
          <div className="notif-dropdown-head">
            <strong style={{ fontSize: 13 }}>Notifications</strong>
            {unreadCount > 0 && (
              <button type="button" className="ghost" style={{ fontSize: 11, padding: "2px 8px" }} onClick={() => markAllRead()}>
                Tout marquer lu
              </button>
            )}
          </div>
          {!notifications || notifications.length === 0 ? (
            <p className="hint" style={{ padding: 14, margin: 0 }}>
              Rien pour l'instant.
            </p>
          ) : (
            notifications.map((n) => (
              <div key={n.id} className={`notif-row${n.read ? "" : " unread"}`}>
                <button type="button" className="notif-item" onClick={() => handleItemClick(n)}>
                  <div>{n.message}</div>
                  <div className="notif-item-date">{formatDate(n.createdAt)}</div>
                </button>
                <button type="button" className="notif-del" aria-label="Effacer cette notification" title="Effacer" onClick={() => dismiss(n)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
          {(pending || (notifications && notifications.length > 0)) && (
            <div className="notif-foot">
              {pending ? (
                <span role="status">
                  Notification effacée ·{" "}
                  <button type="button" className="notif-link" onClick={undo}>
                    Annuler
                  </button>
                </span>
              ) : (
                <span />
              )}
              {notifications && notifications.length > 0 &&
                (confirmClear ? (
                  <span>
                    Tout effacer ?{" "}
                    <button
                      type="button"
                      className="notif-link is-danger"
                      onClick={() => {
                        setConfirmClear(false);
                        clearAll();
                      }}
                    >
                      Oui
                    </button>
                    {" · "}
                    <button type="button" className="notif-link" onClick={() => setConfirmClear(false)}>
                      Non
                    </button>
                  </span>
                ) : (
                  <button type="button" className="notif-link" onClick={() => setConfirmClear(true)}>
                    Tout effacer
                  </button>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
