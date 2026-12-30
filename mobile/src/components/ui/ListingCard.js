// Shared ListingCard (batch 1, mobile): 4:3 image, heading-font
// price, two-line title, city/time, favorite optimistic rollback,
// featured badge black/white (free fair criterion only — owner
// decision open, see web twin).
import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useThemeMode } from "../../ThemeContext";
import { font } from "../../theme";
import { Icon } from "./Icon";
import { useOptimisticToggle } from "./primitives";
import { Skeleton } from "./feedback";

export function ListingCard({
    title, priceLabel, city, timeLabel, imageUrl,
    featured = false, featuredLabel, favorite = false,
    onToggleFavorite, onFavoriteError, favoriteLabel = "favorite",
    onPress, style,
}) {
    const { palette } = useThemeMode();
    const [isFav, toggleFav] = useOptimisticToggle(
        favorite, onToggleFavorite, onFavoriteError);
    return (
        <View style={{
            backgroundColor: palette.surface, borderRadius: 20,
            borderWidth: 1, borderColor: palette.border,
            overflow: "hidden", ...style,
        }}>
            <View style={{ aspectRatio: 4 / 3, backgroundColor: palette.surfaceSunken }}>
                {imageUrl ? (
                    <Image source={{ uri: imageUrl }}
                           style={{ width: "100%", height: "100%" }}
                           resizeMode="cover" />
                ) : (
                    <View style={{
                        flex: 1, alignItems: "center", justifyContent: "center",
                        backgroundColor: palette.categoryBg,
                    }}>
                        <Icon name="image" size={40} color="strong" />
                    </View>
                )}
                {featured ? (
                    <View style={{
                        position: "absolute", top: 10, start: 10,
                        backgroundColor: palette.brandBlack,
                        borderRadius: 999, paddingHorizontal: 10,
                        paddingVertical: 4,
                    }}>
                        <Text style={{
                            color: palette.onMedia, fontFamily: font.bodyBoldFamily,
                            fontWeight: "700", fontSize: 11,
                        }}>{featuredLabel}</Text>
                    </View>
                ) : null}
                <Pressable accessibilityRole="button"
                           accessibilityLabel={favoriteLabel}
                           accessibilityState={{ selected: isFav }}
                           onPress={toggleFav}
                           style={{
                               position: "absolute", top: 6, end: 6,
                               width: 44, height: 44, borderRadius: 22,
                               backgroundColor: palette.surface,
                               alignItems: "center", justifyContent: "center",
                           }}>
                    <Icon name="heart" size={21} filled={isFav}
                          color={isFav ? palette.notify : palette.textMuted} />
                </Pressable>
            </View>
            <Pressable accessibilityRole={onPress ? "button" : undefined}
                       onPress={onPress} style={{ padding: 14 }}>
                {priceLabel ? (
                    <Text style={{
                        color: palette.text, fontFamily: font.headingFamily,
                        fontWeight: "700", fontSize: 19, marginBottom: 4,
                    }}>{priceLabel}</Text>
                ) : null}
                <Text numberOfLines={2} style={{
                    color: palette.text, fontFamily: font.bodyFamily,
                    fontSize: 15, minHeight: 44,
                }}>{title}</Text>
                <View style={{
                    flexDirection: "row", gap: 12, marginTop: 8,
                    alignItems: "center",
                }}>
                    {city ? (
                        <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
                            <Icon name="pin" size={15} color="muted" />
                            <Text style={{
                                color: palette.textMuted,
                                fontFamily: font.bodyFamily, fontSize: 13,
                            }}>{city}</Text>
                        </View>
                    ) : null}
                    {timeLabel ? (
                        <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
                            <Icon name="clock" size={15} color="muted" />
                            <Text style={{
                                color: palette.textMuted,
                                fontFamily: font.bodyFamily, fontSize: 13,
                            }}>{timeLabel}</Text>
                        </View>
                    ) : null}
                </View>
            </Pressable>
        </View>
    );
}

export function ListingCardSkeleton({ style }) {
    return <Skeleton variant="card" style={style} />;
}

export default ListingCard;
