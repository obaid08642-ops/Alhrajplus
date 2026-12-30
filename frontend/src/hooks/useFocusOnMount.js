import { useEffect, useRef } from "react";

// Focus management for a field revealed by an explicit user action
// (dialog opened, OTP/MFA step reached, inline form expanded).
// This replaces the autoFocus prop (jsx-a11y/no-autofocus): the
// attribute fires on page load and disorients assistive tech, while
// moving focus into UI the user just asked for is the expected
// dialog/step pattern. Pass `active=false` while the field is not
// rendered; focus moves when it flips true, after the field mounts.
export default function useFocusOnMount(active = true) {
    const ref = useRef(null);
    useEffect(() => {
        if (active && ref.current
            && typeof ref.current.focus === "function") {
            try { ref.current.focus(); } catch (_) { /* detached */ }
        }
    }, [active]);
    return ref;
}
