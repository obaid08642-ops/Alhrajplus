// Shared feedback surfaces (batch 1): BottomSheet / Dialog / Toast /
// Skeleton / EmptyState / ErrorState. Safe-area aware, spring motion
// with reduced-motion respect, content-shaped skeletons.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, reducedMotion } from "./primitives";
import { Icon } from "./Icon";
import { tr } from "@/contexts/I18nContext";
import useFocusTrap from "@/hooks/useFocusTrap";


/** Bottom sheet: drag handle, pointer drag with snap points
 *  (fractions of viewport height), spring settle, safe-area bottom
 *  padding. Dragging below the lowest snap dismisses. */
export function BottomSheet({ open, ...rest }) {
    // Inner sheet mounts only while open so useFocusTrap (mount-only
    // by contract) actually arms: aria-modal without a trap let Tab
    // escape into the page behind the filter sheet, focus never
    // entered it, and never returned to the opener.
    if (!open) return null;
    return <BottomSheetInner {...rest} />;
}

function BottomSheetInner({ onClose, title, children, footer,
                              snapPoints = [0.5, 0.92], initialSnap = 0 }) {
    const [snap, setSnap] = useState(initialSnap);
    const [dragY, setDragY] = useState(null);
    const startRef = useRef(null);
    const trapRef = useFocusTrap(onClose);
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    // dvh (not innerHeight px): mobile browser chrome shrinking the
    // visible viewport must shrink the sheet with it, or the footer
    // apply button lands below the fold on short screens.
    const height = dragY != null ? dragY : `${snapPoints[snap] * 100}dvh`;
    const onPointerDown = (e) => {
        startRef.current = { y: e.clientY, h: snapPoints[snap] * vh };
        e.currentTarget.setPointerCapture?.(e.pointerId);
    };
    const onPointerMove = (e) => {
        if (!startRef.current) return;
        const next = startRef.current.h + (startRef.current.y - e.clientY);
        setDragY(Math.max(80, Math.min(vh * 0.96, next)));
    };
    const onPointerUp = () => {
        if (!startRef.current) return;
        startRef.current = null;
        const current = (dragY ?? snapPoints[snap] * vh) / vh;
        setDragY(null);
        if (current < snapPoints[0] * 0.62) { onClose?.(); return; }
        let best = 0;
        snapPoints.forEach((p, i) => {
            if (Math.abs(p - current) < Math.abs(snapPoints[best] - current)) best = i;
        });
        setSnap(best);
    };
    return (
        <div role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{
            position: "fixed", inset: 0, background: "var(--overlay)",
            zIndex: 90, display: "flex", alignItems: "flex-end",
        }}>
            <div role="dialog" aria-modal="true" aria-label={title} ref={trapRef}
                 style={{
                     width: "100%", maxWidth: 640, margin: "0 auto",
                     height, maxHeight: "96dvh", display: "flex",
                     flexDirection: "column", overflow: "hidden",
                     background: "var(--surface)",
                     color: "var(--text)",
                     borderStartStartRadius: 28, borderStartEndRadius: 28,
                     // With a footer, the footer owns safe-area
                     // padding; without one the sheet does.
                     paddingBottom: footer ? 0 : "var(--safe-bottom)",
                     transition: dragY != null || reducedMotion()
                         ? "none"
                         : "height var(--motion-sheet) var(--motion-sheet-ease)",
                     animation: reducedMotion()
                         ? "none"
                         : "shaarySheetIn var(--motion-sheet) var(--motion-sheet-ease) both",
                     boxShadow: "var(--shadow-sheet)",
                 }}>
                <div onPointerDown={onPointerDown} onPointerMove={onPointerMove}
                     onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
                     style={{
                         padding: "10px 0 4px", cursor: "grab",
                         touchAction: "none", flex: "0 0 auto",
                     }}>
                    <div aria-hidden="true" style={{
                        width: 44, height: 5, borderRadius: 999,
                        background: "var(--border-strong)", margin: "0 auto",
                    }} />
                    <div style={{
                        display: "flex", alignItems: "center", gap: 8,
                        padding: "6px var(--page-margin) 4px",
                    }}>
                        {title ? (
                            <div style={{
                                flex: 1, minWidth: 0,
                                fontFamily: "var(--font-heading)", fontWeight: 700,
                                fontSize: "var(--font-size-h2)",
                            }}>{title}</div>
                        ) : <span style={{ flex: 1 }} />}
                        <button type="button" data-testid="bottom-sheet-close"
                                aria-label={tr("إغلاق")}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={onClose}
                                style={{
                                    width: 44, height: 44, flex: "0 0 auto",
                                    borderRadius: 999, border: "1px solid var(--border)",
                                    background: "var(--surface-elevated)",
                                    color: "var(--text)", cursor: "pointer",
                                    display: "inline-flex", alignItems: "center",
                                    justifyContent: "center",
                                }}>
                            <Icon name="close" size={18} />
                        </button>
                    </div>
                </div>
                {/* flex + minHeight:0 is the root fix for the cut
                    apply button: without it this scroll area kept its
                    full content height, overflowed the fixed-height
                    sheet and pushed its last row below the viewport
                    instead of scrolling internally. */}
                <div data-testid="bottom-sheet-scroll" style={{
                    flex: "1 1 auto", minHeight: 0, overflowY: "auto",
                    overscrollBehavior: "contain",
                    WebkitOverflowScrolling: "touch",
                    padding: "8px var(--page-margin) 20px",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-body)",
                }}>{children}</div>
                {footer ? (
                    <div data-testid="bottom-sheet-footer" style={{
                        flex: "0 0 auto",
                        padding: "12px var(--page-margin) calc(12px + var(--safe-bottom))",
                        borderTop: "1px solid var(--border)",
                        background: "var(--surface)",
                        boxShadow: "var(--shadow-sheet)",
                    }}>{footer}</div>
                ) : null}
            </div>
        </div>
    );
}

export function Dialog({ open, ...rest }) {
    if (!open) return null;
    return <DialogInner {...rest} />;
}

function DialogInner({ onClose, title, children, actions }) {
    const trapRef = useFocusTrap(onClose);
    return (
        <div role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{
            position: "fixed", inset: 0, background: "var(--overlay)",
            zIndex: 95, display: "flex", alignItems: "center",
            justifyContent: "center", padding: 20,
            paddingTop: "calc(20px + var(--safe-top))",
            paddingBottom: "calc(20px + var(--safe-bottom))",
        }}>
            <div role="dialog" aria-modal="true" aria-label={title} ref={trapRef}
                 style={{
                     width: "100%", maxWidth: 420, background: "var(--surface)",
                     color: "var(--text)", borderRadius: "var(--radius-card)",
                     padding: 22, boxShadow: "var(--shadow-dialog)",
                     animation: reducedMotion() ? "none" : "fadeUp 260ms cubic-bezier(0.34,1.3,0.64,1) both",
                 }}>
                {title ? (
                    <div style={{
                        fontFamily: "var(--font-heading)", fontWeight: 700,
                        fontSize: "var(--font-size-h2)", marginBottom: 10,
                    }}>{title}</div>
                ) : null}
                <div style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-body)", color: "var(--text)",
                }}>{children}</div>
                {actions ? (
                    <div style={{
                        display: "flex", gap: 10, marginTop: 20,
                        justifyContent: "flex-end", flexWrap: "wrap",
                    }}>{actions}</div>
                ) : null}
            </div>
        </div>
    );
}

/** Toast stack. Items: {id, message, tone, actionLabel, onAction}.
 *  Undo actions support optimistic flows (act now, undo on tap). */
export function ToastViewport({ toasts = [], onDismiss }) {
    return (
        <div aria-live="polite" style={{
            position: "fixed", insetInline: 0,
            bottom: "calc(16px + var(--safe-bottom))", zIndex: 120,
            display: "flex", flexDirection: "column", alignItems: "center",
            gap: 8, pointerEvents: "none", paddingInline: 16,
        }}>
            {toasts.map((t) => (
                <Toast key={t.id} {...t} onDismiss={() => onDismiss?.(t.id)} />
            ))}
        </div>
    );
}

export function Toast({ message, tone = "info", actionLabel, onAction,
                        onDismiss, duration = 4200 }) {
    useEffect(() => {
        if (!duration) return undefined;
        const id = setTimeout(() => onDismiss?.(), duration);
        return () => clearTimeout(id);
    }, [duration, onDismiss]);
    const icon = tone === "success" ? "check" : tone === "danger" ? "alert" : "bell";
    const iconColor = tone === "success" ? "var(--on-media-success)"
        : tone === "danger" ? "var(--on-media-danger)" : "var(--on-media-accent)";
    return (
        <div role="status" style={{
            pointerEvents: "auto", display: "flex", alignItems: "center",
            gap: 10, maxWidth: 520, width: "fit-content",
            background: "var(--brand-black)", color: "var(--on-media)",
            borderRadius: "var(--radius-pill)", padding: "10px 16px",
            fontFamily: "var(--font-body)", fontSize: "var(--font-size-small)",
            fontWeight: 700, boxShadow: "var(--shadow-raised)",
            animation: reducedMotion() ? "none" : "fadeUp 300ms cubic-bezier(0.34,1.3,0.64,1) both",
        }}>
            <Icon name={icon} size={18} style={{ color: iconColor }} />
            <span>{message}</span>
            {actionLabel ? (
                <button type="button"
                        onClick={() => { onAction?.(); onDismiss?.(); }}
                        style={{
                            background: "none", border: "none", cursor: "pointer",
                            color: "var(--lime)", fontWeight: 700, minHeight: 44,
                            fontFamily: "var(--font-body)",
                            fontSize: "var(--font-size-small)", padding: "0 6px",
                        }}>{actionLabel}</button>
            ) : null}
            <button type="button" aria-label={tr("إغلاق")} onClick={onDismiss}
                    style={{
                        background: "none", border: "none", cursor: "pointer",
                        color: "var(--on-media)", minWidth: 44, minHeight: 44,
                        display: "inline-flex", alignItems: "center",
                        justifyContent: "center", padding: 0,
                    }}>
                <Icon name="close" size={16} />
            </button>
        </div>
    );
}

export function useToasts() {
    const [toasts, setToasts] = useState([]);
    const push = useCallback((toast) => {
        const id = toast.id || `${Date.now()}-${Math.random()}`;
        setToasts((cur) => [...cur.slice(-2), { ...toast, id }]);
        return id;
    }, []);
    const dismiss = useCallback((id) => {
        setToasts((cur) => cur.filter((t) => t.id !== id));
    }, []);
    return { toasts, push, dismiss };
}

const skeletonBase = {
    background: "var(--skeleton)", borderRadius: 12,
};

/** Content-shaped skeleton: variant mirrors the real layout
 *  (card = listing card, list = rows, text = paragraph lines). */
export function Skeleton({ variant = "text", lines = 3, style }) {
    // Skeleton handoff: shimmer lives in index.css (.shaary-skeleton)
    // instead of a <style> tag per instance; real content mounts with
    // .shaary-content-handoff so the swap resolves in place.
    const pulse = null;
    if (variant === "card") {
        return (
            <div aria-hidden="true" style={{
                background: "var(--surface)", borderRadius: "var(--radius-card)",
                border: "1px solid var(--border)", overflow: "hidden", ...style,
            }}>
                {pulse}
                <div className="shaary-skeleton" style={{ ...skeletonBase, borderRadius: 0, aspectRatio: "4 / 3" }} />
                <div style={{ padding: 14, display: "grid", gap: 8 }}>
                    <div className="shaary-skeleton" style={{ ...skeletonBase, height: 20, width: "45%" }} />
                    <div className="shaary-skeleton" style={{ ...skeletonBase, height: 14, width: "92%" }} />
                    <div className="shaary-skeleton" style={{ ...skeletonBase, height: 14, width: "70%" }} />
                    <div className="shaary-skeleton" style={{ ...skeletonBase, height: 12, width: "55%" }} />
                </div>
            </div>
        );
    }
    if (variant === "list") {
        return (
            <div aria-hidden="true" style={{ display: "grid", gap: 12, ...style }}>
                {pulse}
                {Array.from({ length: lines }).map((_, i) => (
                    <div key={i} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                        <div className="shaary-skeleton" style={{ ...skeletonBase, width: 56, height: 56, borderRadius: 16, flex: "0 0 auto" }} />
                        <div style={{ flex: 1, display: "grid", gap: 7 }}>
                            <div className="shaary-skeleton" style={{ ...skeletonBase, height: 14, width: "80%" }} />
                            <div className="shaary-skeleton" style={{ ...skeletonBase, height: 12, width: "52%" }} />
                        </div>
                    </div>
                ))}
            </div>
        );
    }
    return (
        <div aria-hidden="true" style={{ display: "grid", gap: 8, ...style }}>
            {pulse}
            {Array.from({ length: lines }).map((_, i) => (
                <div key={i} className="shaary-skeleton" style={{
                    ...skeletonBase, height: 14,
                    width: i === lines - 1 ? "58%" : "100%",
                }} />
            ))}
        </div>
    );
}

export function EmptyState({ icon = "inbox", title, message, actionLabel,
                             onAction, style }) {
    return (
        <div role="status" style={{
            textAlign: "center", padding: "36px 20px", ...style,
        }}>
            <div aria-hidden="true" style={{
                width: 76, height: 76, margin: "0 auto 16px",
                borderRadius: "var(--radius-category)",
                background: "var(--category-bg)",
                display: "flex", alignItems: "center", justifyContent: "center",
            }}>
                <Icon name={icon} size={34} color="strong" />
            </div>
            {title ? (
                <div style={{
                    fontFamily: "var(--font-heading)", fontWeight: 700,
                    fontSize: "var(--font-size-h2)", color: "var(--text)",
                    marginBottom: 6,
                }}>{title}</div>
            ) : null}
            {message ? (
                <p style={{
                    margin: "0 auto 18px", maxWidth: 340,
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-body)", color: "var(--text-muted)",
                }}>{message}</p>
            ) : null}
            {actionLabel ? (
                <Button onClick={onAction}>{actionLabel}</Button>
            ) : null}
        </div>
    );
}

export function ErrorState({ title, message, retryLabel, onRetry, style }) {
    return (
        <div role="alert" style={{ textAlign: "center", padding: "36px 20px", ...style }}>
            <div aria-hidden="true" style={{
                width: 76, height: 76, margin: "0 auto 16px",
                borderRadius: "var(--radius-category)",
                background: "var(--category-bg)",
                display: "flex", alignItems: "center", justifyContent: "center",
            }}>
                <Icon name="alert" size={34} style={{ color: "var(--danger)" }} />
            </div>
            {title ? (
                <div style={{
                    fontFamily: "var(--font-heading)", fontWeight: 700,
                    fontSize: "var(--font-size-h2)", color: "var(--text)",
                    marginBottom: 6,
                }}>{title}</div>
            ) : null}
            {message ? (
                <p style={{
                    margin: "0 auto 18px", maxWidth: 340,
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-body)", color: "var(--text-muted)",
                }}>{message}</p>
            ) : null}
            {retryLabel ? (
                <Button variant="secondary" icon="refresh" onClick={onRetry}>
                    {retryLabel}
                </Button>
            ) : null}
        </div>
    );
}
