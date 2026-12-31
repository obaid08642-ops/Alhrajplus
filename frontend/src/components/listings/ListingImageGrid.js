// Listing-photo grid for create/edit: renders the plain grid
// (same tiles, same arrow/star/delete controls) immediately, then
// swaps in the dnd-kit sortable grid once its chunk loads. If the
// chunk fails, the plain grid stays — reordering by buttons keeps
// working and upload/delete/preview never depend on the library.
// Duplicate URLs (should not survive upstream dedupe) also stay
// plain, since dnd-kit ids must be unique.
import { useEffect, useState } from "react";
import { tr } from "@/contexts/I18nContext";
import ListingImageTile, { IMAGE_GRID_CLASS } from "./ListingImageTile";

export default function ListingImageGrid(props) {
    const { images } = props;
    const [Sortable, setSortable] = useState(null);
    const unique = new Set(images).size === images.length;
    useEffect(() => {
        if (images.length < 2 || !unique || Sortable) return undefined;
        let cancelled = false;
        import("./SortableImageGrid")
            .then((m) => { if (!cancelled) setSortable(() => m.default); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [images.length, unique, Sortable]);

    return (
        <>
            {Sortable && unique ? (
                <Sortable {...props} />
            ) : (
                <div className={IMAGE_GRID_CLASS} data-testid="plain-image-grid">
                    {images.map((src, i) => (
                        <ListingImageTile key={`${src}-${i}`} src={src}
                            index={i} total={images.length}
                            onRemove={props.onRemove}
                            onCover={props.onCover}
                            onMove={props.onMove} />
                    ))}
                </div>
            )}
            {images.length > 1 && (
                <p className="text-[11px] leading-5 text-[var(--text-muted)] font-arabic-body">
                    {tr("الصورة الأولى هي الرئيسية — اسحب من المقبض للترتيب، أو استخدم الأسهم والنجمة")}
                </p>
            )}
        </>
    );
}
