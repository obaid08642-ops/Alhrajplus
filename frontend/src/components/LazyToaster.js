import { useEffect } from "react";
import { Toaster } from "sonner";
import { markToasterReady } from "@/lib/toast";

// Mounted lazily from App so sonner stays out of the entry chunk
// (post-762 speed audit); still mounts at boot, in parallel with
// first paint. markToasterReady flushes any entry-chunk toastError
// calls queued before this chunk landed.
export default function LazyToaster() {
    useEffect(() => { markToasterReady(); }, []);
    return <Toaster position="top-center" richColors closeButton />;
}
