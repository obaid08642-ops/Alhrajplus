// Drag-to-reorder listing photos (dnd kit, MIT) — web only, and
// only ever loaded through ListingImageGrid's dynamic import, so
// neither the entry chunk nor the post-listing chunk pays for it
// until photos exist. Pointer (touch + mouse, 8px activation so
// taps/scroll are never hijacked), keyboard (space to lift, arrows
// to move, space to drop, esc to cancel) and Arabic screen-reader
// announcements. The arrow/star buttons on each tile remain as the
// non-drag alternative; upload/delete/preview are untouched.
import {
    DndContext, KeyboardSensor, PointerSensor, closestCenter,
    useSensor, useSensors,
} from "@dnd-kit/core";
import {
    SortableContext, arrayMove, rectSortingStrategy,
    sortableKeyboardCoordinates, useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { tr } from "@/contexts/I18nContext";
import { fill } from "@/lib/earnedCoins";
import { prefersReducedMotion } from "@/lib/motionTokens";
import ListingImageTile, { IMAGE_GRID_CLASS } from "./ListingImageTile";

function SortableTile(props) {
    const {
        attributes, listeners, setNodeRef, transform, transition,
        isDragging,
    } = useSortable({ id: props.src });
    return (
        <div ref={setNodeRef}
            style={{
                transform: CSS.Transform.toString(transform),
                transition: prefersReducedMotion() ? "none" : transition,
            }}
            className={props.index === 0 && props.total >= 3
                ? "col-span-2" : undefined}>
            <ListingImageTile {...props} dragging={isDragging}
                dragHandleProps={{ ...attributes, ...listeners }} />
        </div>
    );
}

export default function SortableImageGrid({
    images, onReorder, onRemove, onCover, onMove,
}) {
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );
    const positionOf = (id) => images.indexOf(id) + 1;
    const announce = (key, id) => fill(tr(key), {
        n: positionOf(id), total: images.length,
    });
    const onDragEnd = ({ active, over }) => {
        if (!over || active.id === over.id) return;
        const from = images.indexOf(active.id);
        const to = images.indexOf(over.id);
        if (from < 0 || to < 0) return;
        onReorder(arrayMove(images, from, to));
    };
    return (
        <DndContext sensors={sensors} collisionDetection={closestCenter}
            onDragEnd={onDragEnd}
            accessibility={{
                screenReaderInstructions: {
                    draggable: tr("اسحب لترتيب الصورة"),
                },
                announcements: {
                    onDragStart: ({ active }) =>
                        announce("تم التقاط الصورة {n} من {total}", active.id),
                    onDragOver: ({ active, over }) => (over
                        ? announce("الصورة {n} من {total}", over.id)
                        : announce("الصورة {n} من {total}", active.id)),
                    onDragEnd: ({ active, over }) => (over
                        ? announce("تم وضع الصورة في الموضع {n} من {total}", over.id)
                        : announce("تم وضع الصورة في الموضع {n} من {total}", active.id)),
                    onDragCancel: ({ active }) =>
                        announce("أُلغي ترتيب الصورة {n} من {total}", active.id),
                },
            }}>
            <SortableContext items={images} strategy={rectSortingStrategy}>
                <div className={IMAGE_GRID_CLASS} data-testid="sortable-image-grid">
                    {images.map((src, i) => (
                        <SortableTile key={src} src={src} index={i}
                            total={images.length} onRemove={onRemove}
                            onCover={onCover} onMove={onMove} />
                    ))}
                </div>
            </SortableContext>
        </DndContext>
    );
}
