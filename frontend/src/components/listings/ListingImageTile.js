// One listing-photo tile in create/edit (shared by the plain grid
// and the dnd-kit sortable grid so both distribute controls the
// same way). Distribution: drag handle top-start, delete top-end,
// and a single bottom control bar (make-main / move / move) with
// every target 44px — the old tile stacked four 44px circles on a
// ~110px square. The first photo is «الرئيسية» (main) and spans
// wide when there are 3+ photos, giving the grid a clear hierarchy
// instead of identical crowded squares.
import { Icon } from "@/components/ui/Icon";
import { tr } from "@/contexts/I18nContext";

export function imageTileClassName(index, total) {
    const main = index === 0 && total >= 3;
    return `relative overflow-hidden rounded-[20px] border border-[var(--border)] bg-[var(--surface-sunken)] ${
        main ? "col-span-2 aspect-[16/10]" : "aspect-square"}`;
}

export const IMAGE_GRID_CLASS =
    "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5";

const circleBtn =
    "hover:opacity-90 transition-opacity w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center shrink-0";

export default function ListingImageTile({
    src, index, total, onRemove, onCover, onMove,
    dragHandleProps = null, dragging = false,
}) {
    const isMain = index === 0;
    return (
        <div data-testid={`img-tile-${index}`}
            className={`${imageTileClassName(index, total)} ${
                dragging
                    ? "opacity-70 ring-2 ring-[var(--primary)] z-10"
                    : ""}`}>
            <img src={src} alt="" loading="lazy" decoding="async"
                width={480} height={480} draggable={false}
                className="absolute inset-0 w-full h-full object-cover" />
            {dragHandleProps && total > 1 && (
                <button type="button" data-testid={`img-drag-${index}`}
                    aria-label={`${tr("اسحب لترتيب الصورة")} ${index + 1}/${total}`}
                    {...dragHandleProps}
                    className={`hover:opacity-90 absolute top-2 start-2 ${circleBtn} bg-[var(--media-overlay)] text-[var(--on-media)] cursor-grab active:cursor-grabbing touch-none`}>
                    <Icon name="grip" size={20} />
                </button>
            )}
            <button type="button" data-testid={`remove-img-${index}`}
                onClick={() => onRemove(index)} aria-label={tr("حذف")}
                className={`hover:opacity-90 absolute top-2 end-2 ${circleBtn} bg-[var(--danger)] text-[var(--on-danger)]`}>
                <Icon name="close" size={16} />
            </button>
            {isMain && (
                <span data-testid="img-main-label"
                    className="absolute top-2 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 bg-[var(--lime)] text-[var(--on-lime)] text-[12px] font-arabic font-bold px-2.5 py-1 rounded-full">
                    {tr("الرئيسية")}
                </span>
            )}
            {total > 1 && (
                <div className="absolute inset-x-2 bottom-2 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-between px-0.5">
                    <button type="button" data-testid={`img-cover-${index}`}
                        onClick={() => onCover(index)}
                        disabled={isMain}
                        aria-label={tr("اجعلها الغلاف")}
                        className={`hover:bg-[var(--media-overlay)] ${circleBtn} text-[var(--on-media)] disabled:opacity-40`}>
                        <Icon name="star" size={16} filled={isMain} />
                    </button>
                    <button type="button" data-testid={`img-move-prev-${index}`}
                        onClick={() => onMove(index, -1)} disabled={isMain}
                        aria-label={tr("نقل للأمام")}
                        className={`hover:bg-[var(--media-overlay)] ${circleBtn} text-[var(--on-media)] text-base disabled:opacity-40`}>
                        <span aria-hidden="true">‹</span>
                    </button>
                    <button type="button" data-testid={`img-move-next-${index}`}
                        onClick={() => onMove(index, 1)}
                        disabled={index === total - 1}
                        aria-label={tr("نقل للخلف")}
                        className={`hover:bg-[var(--media-overlay)] ${circleBtn} text-[var(--on-media)] text-base disabled:opacity-40`}>
                        <span aria-hidden="true">›</span>
                    </button>
                </div>
            )}
        </div>
    );
}
