// Shared ListingCard (batch 1): 4:3 image, price in heading font,
// two-line title, city/time, favorite with optimistic rollback,
// featured badge black/white. NOTE (plan conflict 2): the featured
// badge must only render under a free, fair, declared criterion —
// callers pass `featured` only then; the criterion decision is the
// owner's and still open.
import React from "react";
import { Icon } from "./Icon";
import { useOptimisticToggle } from "./primitives";
import { Skeleton } from "./feedback";
import { optimizeImage, buildSrcSet } from "../../lib/imageOptimizer";

export function ListingCard({
    title, priceLabel, city, timeLabel, imageUrl, imageAlt = "",
    featured = false, featuredLabel, favorite = false,
    onToggleFavorite, onFavoriteError, favoriteLabel = "favorite",
    onClick, style,
}) {
    const [isFav, toggleFav] = useOptimisticToggle(
        favorite, onToggleFavorite, onFavoriteError);
    return (
        <article className="shaary-card-enter" style={{
            background: "var(--surface)", color: "var(--text)",
            borderRadius: "var(--radius-card)", border: "1px solid var(--border)",
            overflow: "hidden", boxShadow: "var(--shadow-card)",
            ...style,
        }}>
            <div style={{ position: "relative", aspectRatio: "4 / 3", background: "var(--surface-sunken)" }}>
                {imageUrl ? (
                    <img src={optimizeImage(imageUrl, { w: 480 })} srcSet={buildSrcSet(imageUrl, [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 320px" alt={imageAlt} loading="lazy" decoding="async" width={480} height={360}
                         style={{
                             width: "100%", height: "100%", objectFit: "cover",
                             display: "block",
                         }} />
                ) : (
                    <div aria-hidden="true" style={{
                        width: "100%", height: "100%", display: "flex",
                        alignItems: "center", justifyContent: "center",
                        background: "var(--category-bg)",
                    }}>
                        <Icon name="image" size={40} color="strong" />
                    </div>
                )}
                {featured ? (
                    <span style={{
                        position: "absolute", top: 10, insetInlineStart: 10,
                        background: "var(--brand-black)", color: "var(--on-media)",
                        borderRadius: "var(--radius-pill)", padding: "4px 10px",
                        fontFamily: "var(--font-body)", fontWeight: 700,
                        fontSize: "var(--font-size-label)",
                    }}>{featuredLabel}</span>
                ) : null}
                <button type="button" aria-label={favoriteLabel}
                        aria-pressed={isFav}
                        onClick={(e) => { e.stopPropagation(); toggleFav(); }}
                        style={{
                            position: "absolute", top: 6, insetInlineEnd: 6,
                            width: 44, height: 44, borderRadius: "50%",
                            border: "none", cursor: "pointer",
                            background: "var(--surface)",
                            display: "inline-flex", alignItems: "center",
                            justifyContent: "center",
                            boxShadow: "var(--shadow-raised)",
                        }}>
                    <Icon name="heart" size={20} filled={isFav}
                          style={{ color: isFav ? "var(--notify)" : "var(--text-muted)" }} />
                </button>
            </div>
            <button type="button" onClick={onClick} style={{
                display: "block", width: "100%", textAlign: "start",
                background: "none", border: "none", cursor: onClick ? "pointer" : "default",
                padding: 14, color: "inherit",
            }}>
                {priceLabel ? (
                    <div style={{
                        fontFamily: "var(--font-heading)", fontWeight: 700,
                        fontSize: "var(--font-size-h2)", color: "var(--text)",
                        marginBottom: 4,
                    }}>{priceLabel}</div>
                ) : null}
                <div style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-body)", color: "var(--text)",
                    display: "-webkit-box", WebkitLineClamp: 2,
                    WebkitBoxOrient: "vertical", overflow: "hidden",
                    minHeight: "2.9em",
                }}>{title}</div>
                <div style={{
                    display: "flex", alignItems: "center", gap: 12,
                    marginTop: 8, color: "var(--text-muted)",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--font-size-small)",
                }}>
                    {city ? (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Icon name="pin" size={16} />{city}
                        </span>
                    ) : null}
                    {timeLabel ? (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Icon name="clock" size={16} />{timeLabel}
                        </span>
                    ) : null}
                </div>
            </button>
        </article>
    );
}

export function ListingCardSkeleton({ style }) {
    return <Skeleton variant="card" style={style} />;
}

export default ListingCard;
