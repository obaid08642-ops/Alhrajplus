import { Helmet } from "react-helmet-async";

/** Robots-only guard for private/search routes (wired centrally in App.js). */
export function NoIndexSEO() {
    return (
        <Helmet>
            <meta name="robots" content="noindex, follow" />
            <meta name="googlebot" content="noindex, follow" />
        </Helmet>
    );
}
