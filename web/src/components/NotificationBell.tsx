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
  const bellRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      bellRef.current?.focus(); // au clavier, on revient sur la cloche
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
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
        ref={bellRef}
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} non lue${unreadCount > 1 ? "s" : ""}` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">🔔</span>
        {unreadCount > 0 && <span className="notif-badge" aria-hidden="true">{unreadCount > 9 ? "9+" : unreadCount}</span>}
      </button>
      {/* Zone toujours présente : les lecteurs d'écran n'annoncent que ce qui change dedans. */}
      <span className="sr-only" role="status">
        {open && pending ? "Notification effacée. Bouton Annuler en bas de la liste." : ""}
      </span>
      {open && (
        <div className="notif-dropdown">
          <div className="notif-dropdown-head">
            <strong ref={headRef} tabIndex={-1} style={{ fontSize: 13, outline: "none" }}>Notifications</strong>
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
                  <div>
                    {!n.read && <span className="sr-only">Non lue : </span>}
                    {n.message}
                  </div>
                  <div className="notif-item-date">{formatDate(n.createdAt)}</div>
                </button>
                <button type="button" className="notif-del" aria-label={`Effacer : ${n.message}`} title="Effacer" onClick={() => { dismiss(n); headRef.current?.focus(); }}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
          {(pending || (notifications && notifications.length > 0)) && (
            <div className="notif-foot">
              {pending ? (
                <span>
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
                        headRef.current?.focus();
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
