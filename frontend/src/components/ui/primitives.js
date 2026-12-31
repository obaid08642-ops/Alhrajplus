// Shared primitives (batch 1): Button / Input / Select / Chips /
// Tabs / Header / NotifyBadge. Identity tokens only; every target
// >=44px; focus ring is the strong double ring from index.css.
import React, { useCallback, useId, useRef, useState } from "react";
import { Icon } from "./Icon";
import { visibleFieldError } from "@/lib/formUx";

const reducedMotion = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Optimistic toggle with rollback: flips instantly, reverts and
 *  reports if the commit rejects. Used by favorite/bookmark etc. */
export function useOptimisticToggle(initial, commit, onError) {
    const [value, setValue] = useState(!!initial);
    const [pending, setPending] = useState(false);
    const busy = useRef(false);
    const toggle = useCallback(async () => {
        if (busy.current) return;
        busy.current = true;
        const next = !value;
        setValue(next);
        setPending(true);
        try {
            if (commit) await commit(next);
        } catch (err) {
            setValue(!next); // rollback
            if (onError) onError(err);
        } finally {
            busy.current = false;
            setPending(false);
        }
    }, [value, commit, onError]);
    return [value, toggle, pending];
}

const BUTTON_VARIANTS = {
    primary: { background: "var(--primary)", color: "var(--on-primary)", border: "2px solid transparent" },
    lime: { background: "var(--lime)", color: "var(--on-lime)", border: "2px solid transparent" },
    secondary: { background: "var(--surface)", color: "var(--text)", border: "2px solid var(--border-strong)" },
    danger: { background: "var(--danger)", color: "var(--on-danger)", border: "2px solid transparent" },
    ghost: { background: "transparent", color: "var(--primary-text)", border: "2px solid transparent" },
};

const BUTTON_SIZES = {
    sm: { minHeight: 44, padding: "0 16px", fontSize: "var(--font-size-small)" },
    md: { minHeight: 48, padding: "0 22px", fontSize: "var(--font-size-body)" },
    lg: { minHeight: 52, padding: "0 28px", fontSize: "var(--font-size-body)" },
};

export function Button({ variant = "primary", size = "md", loading = false, disabled,
                         icon, children, style, className, type = "button", ...rest }) {
    const isDisabled = disabled || loading;
    const sz = BUTTON_SIZES[size] || BUTTON_SIZES.md;
    return (
        <button type={type} disabled={isDisabled} aria-busy={loading || undefined}
                data-variant={variant}
                className={className ? `shaary-btn ${className}` : "shaary-btn"}
                style={{
                    ...BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.primary,
                    minHeight: sz.minHeight, minWidth: 44, padding: sz.padding,
                    borderRadius: "var(--radius-pill)",
                    fontFamily: "var(--font-body)", fontWeight: 700,
                    fontSize: sz.fontSize, cursor: isDisabled ? "not-allowed" : "pointer",
                    opacity: isDisabled ? "var(--state-disabled-opacity)" : 1,
                    display: "inline-flex", alignItems: "center",
                    justifyContent: "center", gap: 8,
                    boxShadow: variant === "ghost" || isDisabled ? "none"
                        : "inset 0 1px 0 color-mix(in srgb, var(--surface) 35%, transparent), 0 8px 20px -10px color-mix(in srgb, var(--primary) 65%, transparent)",
                    letterSpacing: "0.1px",
                    transition: reducedMotion() ? "none" : "transform var(--motion-press) ease, filter 160ms ease, box-shadow 160ms ease",
                    ...style,
                }} {...rest}>
            {loading
                ? <span aria-hidden="true" className="shaary-spinner" style={{
                      width: 18, height: 18, borderRadius: "50%", flex: "0 0 auto",
                      border: "3px solid currentColor", borderTopColor: "transparent",
                  }} />
                : icon ? <Icon name={icon} size={20} /> : null}
            {children}
        </button>
    );
}

function FieldShell({ label, error, hint, htmlFor, messageId, children }) {
    return (
        <label htmlFor={htmlFor} style={{ display: "block" }}>
            {label ? (
                <span style={{
                    display: "block", marginBottom: 6, fontWeight: 700,
                    fontSize: "var(--font-size-small)", color: "var(--text)",
                    fontFamily: "var(--font-body)",
                }}>{label}</span>
            ) : null}
            {children}
            {error ? (
                <span id={messageId} role="alert" style={{
                    display: "block", marginTop: 6,
                    fontSize: "var(--font-size-small)", color: "var(--danger)",
                    fontFamily: "var(--font-body)",
                }}>{error}</span>
            ) : hint ? (
                <span id={messageId} style={{
                    display: "block", marginTop: 6,
                    fontSize: "var(--font-size-small)", color: "var(--text-muted)",
                    fontFamily: "var(--font-body)",
                }}>{hint}</span>
            ) : null}
        </label>
    );
}

const fieldStyle = (focused, error) => ({
    width: "100%", minHeight: 52, boxSizing: "border-box",
    padding: "0 18px", borderRadius: "var(--radius-pill)",
    background: "var(--surface)", color: "var(--text)",
    fontFamily: "var(--font-body)", fontSize: "var(--font-size-body)",
    border: `2px solid ${error ? "var(--danger)" : focused ? "var(--primary-strong)" : "var(--border-strong)"}`,
    boxShadow: focused && !error
        ? "0 0 0 4px color-mix(in srgb, var(--focus-ring) 28%, transparent)"
        : "none",
    outline: "none",
});

export function Input({ label, error, hint, id, style, disabled,
                        showError, onFocus, onBlur, ...rest }) {
    const [focused, setFocused] = useState(false);
    const [touched, setTouched] = useState(false);
    const autoId = useId();
    const inputId = id || autoId;
    // Never red before the field was touched (or the caller forces
    // errors visible after a submit attempt via showError).
    const shownError = visibleFieldError(error,
        { touched, submitAttempted: showError === true });
    const messageId = (shownError || hint) ? `${inputId}-msg` : undefined;
    return (
        <FieldShell label={label} error={shownError} hint={hint} htmlFor={inputId}
                    messageId={messageId}>
            <input {...rest} id={inputId} aria-label={label}
                   aria-invalid={!!shownError}
                   aria-describedby={messageId} disabled={disabled}
                   onFocus={(e) => { setFocused(true); onFocus?.(e); }}
                   onBlur={(e) => { setFocused(false); setTouched(true); onBlur?.(e); }}
                   style={{ ...fieldStyle(focused && !disabled, shownError),
                            opacity: disabled ? "var(--state-disabled-opacity)" : 1,
                            ...style }} />
        </FieldShell>
    );
}

export function Select({ label, error, hint, id, options = [], style,
                         disabled, placeholder, showError, value,
                         onFocus, onBlur, ...rest }) {
    const [focused, setFocused] = useState(false);
    const [touched, setTouched] = useState(false);
    const autoId = useId();
    const selectId = id || autoId;
    const shownError = visibleFieldError(error,
        { touched, submitAttempted: showError === true });
    const messageId = (shownError || hint) ? `${selectId}-msg` : undefined;
    const safeOptions = Array.isArray(options) ? options : [];
    // A value with no matching option rendered blank (or as the first
    // option) — the classic "dropdown is broken" look. Show the
    // placeholder instead until a real option is chosen.
    const current = value == null ? "" : String(value);
    const unmatched = current !== ""
        && !safeOptions.some((o) => String(o.value) === current);
    return (
        <FieldShell label={label} error={shownError} hint={hint} htmlFor={selectId}
                    messageId={messageId}>
            <span style={{ position: "relative", display: "block" }}>
                <select {...rest} id={selectId} aria-label={label}
                        aria-invalid={!!shownError}
                        aria-describedby={messageId}
                        disabled={disabled || !safeOptions.length}
                        {...(value === undefined ? {}
                            : { value: unmatched ? "" : current })}
                        onFocus={(e) => { setFocused(true); onFocus?.(e); }}
                        onBlur={(e) => { setFocused(false); setTouched(true); onBlur?.(e); }}
                        style={{
                            ...fieldStyle(focused && !disabled, shownError),
                            appearance: "none", paddingInlineEnd: 44,
                            opacity: disabled || !safeOptions.length
                                ? "var(--state-disabled-opacity)" : 1,
                            ...style,
                        }}>
                    {placeholder != null || unmatched ? (
                        <option value="">{placeholder || ""}</option>
                    ) : null}
                    {safeOptions.map((o) => (
                        <option key={String(o.value)} value={o.value}>{o.label}</option>
                    ))}
                </select>
                <Icon name="chevronDown" size={20} color="muted"
                      style={{
                          position: "absolute", insetInlineEnd: 16, top: "50%",
                          transform: "translateY(-50%)", pointerEvents: "none",
                      }} />
            </span>
        </FieldShell>
    );
}

export function Chip({ selected, count, children, style, disabled, className, ...rest }) {
    return (
        <button type="button" aria-pressed={!!selected} disabled={disabled}
                className={className ? `shaary-chip hover:opacity-90 ${className}` : "shaary-chip hover:opacity-90"}
                style={{
                    minHeight: 44, padding: "0 16px",
                    opacity: disabled ? "var(--state-disabled-opacity)" : 1,
                    borderRadius: "var(--radius-pill)",
                    background: selected ? "var(--primary)" : "var(--surface)",
                    color: selected ? "var(--on-primary)" : "var(--text)",
                    border: `2px solid ${selected ? "transparent" : "var(--border)"}`,
                    boxShadow: selected ? "0 6px 16px -8px color-mix(in srgb, var(--primary) 70%, transparent)" : "0 2px 8px -4px color-mix(in srgb, var(--brand-black) 18%, transparent)",
                    fontFamily: "var(--font-body)", fontWeight: 700,
                    fontSize: "var(--font-size-small)",
                    cursor: disabled ? "not-allowed" : "pointer",
                    display: "inline-flex", alignItems: "center", gap: 6,
                    ...style,
                }} {...rest}>
            {children}
            {count != null ? <NotifyBadge count={count} /> : null}
        </button>
    );
}

/** Notify count: coral fill, BLACK text (owner decision; white on
 *  coral is 3.38:1 and fails small text). */
export function NotifyBadge({ count, style }) {
    if (!count) return null;
    const label = count > 99 ? "99+" : String(count);
    return (
        <span aria-label={label} style={{
            minWidth: 20, height: 20, padding: "0 6px", boxSizing: "border-box",
            borderRadius: "var(--radius-pill)", background: "var(--notify)",
            color: "var(--on-notify)", fontFamily: "var(--font-body)",
            fontWeight: 700, fontSize: "var(--font-size-label)",
            fontVariantNumeric: "tabular-nums",
            display: "inline-flex", alignItems: "center", justifyContent: "center",
            ...style,
        }}>{label}</span>
    );
}

export function Tabs({ tabs = [], value, onChange, ariaLabel, style }) {
    const listRef = useRef(null);
    const onKeyDown = (e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const rtl = typeof document !== "undefined"
            && document.documentElement.dir === "rtl";
        const idx = tabs.findIndex((t) => t.value === value);
        let next = idx;
        if (e.key === "Home") next = tabs.findIndex((t) => !t.disabled);
        else if (e.key === "End") {
            next = tabs.length - 1;
            while (next > 0 && tabs[next].disabled) next -= 1;
        }
        else {
            const dir = (e.key === "ArrowRight") !== rtl ? 1 : -1;
            next = idx;
            for (let step = 0; step < tabs.length; step += 1) {
                next = (next + dir + tabs.length) % tabs.length;
                if (!tabs[next].disabled) break;
            }
        }
        if (next < 0 || tabs[next].disabled) return;
        onChange?.(tabs[next].value);
        listRef.current?.querySelectorAll('[role="tab"]')[next]?.focus();
    };
    return (
        <div ref={listRef} role="tablist" aria-label={ariaLabel}
             style={{
                 display: "flex", gap: 4, padding: 4,
                 background: "var(--surface-sunken)",
                 borderRadius: "var(--radius-pill)", ...style,
             }}>
            {tabs.map((t) => {
                const active = t.value === value;
                return (
                    <button key={String(t.value)} type="button" role="tab"
                            className="shaary-tab" disabled={!!t.disabled}
                            aria-selected={active} tabIndex={active && !t.disabled ? 0 : -1}
                            onKeyDown={onKeyDown}
                            onClick={() => onChange?.(t.value)}
                            style={{
                                flex: 1, minHeight: 44, padding: "0 14px",
                                borderRadius: "var(--radius-pill)", border: "none",
                                background: active ? "var(--surface)" : "transparent",
                                color: active ? "var(--primary-strong)" : "var(--text-muted)",
                                fontFamily: "var(--font-body)", fontWeight: 700,
                                fontSize: "var(--font-size-small)", cursor: "pointer",
                                display: "inline-flex", alignItems: "center",
                                justifyContent: "center", gap: 6,
                                boxShadow: active ? "var(--shadow-card)" : "none",
                                opacity: t.disabled ? "var(--state-disabled-opacity)" : 1,
                            }}>
                        {t.icon ? <Icon name={t.icon} size={18} /> : null}
                        {t.label}
                        {t.count != null ? <NotifyBadge count={t.count} /> : null}
                    </button>
                );
            })}
        </div>
    );
}

/** Brand mark (orange bag, from docs/design/shaary-mark-orange.svg). */
export function ShaaryMark({ size = 36, white = false }) {
    const bag = white ? "var(--on-media)" : "var(--primary)";
    const side = white ? "var(--brand-black)" : "var(--on-media)";
    const mid = white ? "var(--lime)" : "var(--brand-black)";
    return (
        <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
            <path d="M32 34V26a18 18 0 0 1 36 0v8" fill="none" stroke={bag}
                  strokeWidth="9" strokeLinecap="round" />
            <rect x="8" y="30" width="84" height="66" rx="18" fill={bag} />
            <circle cx="38" cy="72" r="9" fill={side} />
            <circle cx="62" cy="72" r="9" fill={side} />
            <circle cx="50" cy="51" r="9" fill={mid} />
        </svg>
    );
}

export function Header({ title = "شاري", actions, onLogoClick, style }) { // i18n-data: brand name, not translatable copy
    return (
        <header style={{
            background: "var(--bg)", color: "var(--text)",
            paddingTop: "var(--safe-top)",
            paddingInline: "var(--page-margin)",
            minHeight: 60, display: "flex", alignItems: "center",
            justifyContent: "space-between", gap: 12, ...style,
        }}>
            <button type="button" onClick={onLogoClick} aria-label={title}
                    style={{
                        display: "inline-flex", alignItems: "center", gap: 8,
                        background: "none", border: "none", cursor: "pointer",
                        minHeight: 44, padding: 0, color: "var(--text)",
                    }}>
                <ShaaryMark size={36} />
                <span style={{
                    fontFamily: "var(--font-heading)", fontWeight: 700,
                    fontSize: "var(--font-size-h2)",
                }}>{title}</span>
            </button>
            {actions ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {actions}
                </div>
            ) : null}
        </header>
    );
}

export { reducedMotion };
