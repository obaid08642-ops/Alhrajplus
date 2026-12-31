// Drag-to-reorder listing photos (mobile dnd-kit equivalent,
// 2026-12-31): long-press a photo and drag it along the strip with
// Gesture Handler + Reanimated; neighbours slide aside, release
// commits through onReorder. Accessible alternative always visible:
// move-back / move-forward buttons (44pt targets) and tap-to-cover.
// First photo carries the «الرئيسية» badge. Upload/remove stay the
// caller's — this component only reports order/removal intent, so
// the existing upload pipeline cannot break here.
import React, { useState } from "react";
import { I18nManager, Image, Pressable, ScrollView, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
    useAnimatedStyle, useSharedValue, withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Icon } from "./Icon";
import { useReducedMotion } from "./motion";
import { dragShiftSlots, reorderMove } from "../../motionMath";
import { hapticSelection } from "../../haptics";

export const SORTABLE_ITEM_W = 88;
export const SORTABLE_GAP = 10;
const SLOT = SORTABLE_ITEM_W + SORTABLE_GAP;

function SortableItem({
    url, index, count, palette, labels, drag, reduced,
    onReorder, onRemove, onMakeCover, onDragState, testIDPrefix,
}) {
    const gesture = Gesture.Pan()
        .activateAfterLongPress(250)
        .onStart(() => {
            drag.active.value = index;
            drag.translation.value = 0;
            drag.target.value = index;
            scheduleOnRN(onDragState, true);
            scheduleOnRN(hapticSelection);
        })
        .onUpdate((e) => {
            drag.translation.value = e.translationX;
            const steps = Math.round(
                (I18nManager.isRTL ? -e.translationX : e.translationX) / SLOT);
            drag.target.value = Math.min(
                count - 1, Math.max(0, index + steps));
        })
        .onEnd(() => {
            const target = drag.target.value;
            drag.active.value = -1;
            drag.translation.value = 0;
            drag.target.value = -1;
            scheduleOnRN(onDragState, false);
            if (target !== index) scheduleOnRN(onReorder, index, target);
        })
        .onFinalize(() => {
            if (drag.active.value === index) {
                drag.active.value = -1;
                drag.translation.value = 0;
                drag.target.value = -1;
                scheduleOnRN(onDragState, false);
            }
        });

    const animatedStyle = useAnimatedStyle(() => {
        const active = drag.active.value;
        if (active === index) {
            return {
                transform: [
                    { translateX: drag.translation.value },
                    { scale: reduced ? 1 : 1.05 },
                ],
                zIndex: 10,
                opacity: 0.96,
            };
        }
        const shift = dragShiftSlots(index, active, drag.target.value);
        const dir = I18nManager.isRTL ? -1 : 1;
        return {
            transform: [{
                translateX: withTiming(shift * SLOT * dir, {
                    duration: reduced ? 0 : 180,
                }),
            }, { scale: 1 }],
            zIndex: 1,
            opacity: 1,
        };
    });

    const moveBtn = (dir, label, icon, testID) => (
        <Pressable accessibilityRole="button" accessibilityLabel={label}
                   accessibilityState={{ disabled: dir < 0 ? index === 0 : index === count - 1 }}
                   disabled={dir < 0 ? index === 0 : index === count - 1}
                   testID={testID}
                   onPress={() => onReorder(index, index + dir)}
                   style={({ pressed }) => ({
                       width: 44, height: 44, borderRadius: 999,
                       alignItems: "center", justifyContent: "center",
                       backgroundColor: palette.surfaceSunken,
                       opacity: (dir < 0 ? index === 0 : index === count - 1)
                           ? 0.35 : pressed ? 0.8 : 1,
                   })}>
            <Icon name={icon} size={20} color={palette.text} />
        </Pressable>
    );

    return (
        <Animated.View style={[{ width: SORTABLE_ITEM_W }, animatedStyle]}>
            <GestureDetector gesture={gesture}>
                <View>
                    <Pressable accessibilityRole="button"
                               accessibilityLabel={labels.makeCover}
                               onPress={() => onMakeCover(index)}
                               testID={`${testIDPrefix}-cover-${index}`}>
                        <Image source={{ uri: url }}
                               style={{
                                   width: SORTABLE_ITEM_W, height: SORTABLE_ITEM_W,
                                   borderRadius: 16,
                                   borderWidth: index === 0 ? 2 : 0,
                                   borderColor: palette.lime,
                                   backgroundColor: palette.surfaceSunken,
                               }} />
                    </Pressable>
                    {index === 0 ? (
                        <View style={{
                            position: "absolute", bottom: 6, start: 6,
                            backgroundColor: palette.lime, borderRadius: 999,
                            paddingHorizontal: 8, paddingVertical: 3,
                        }}>
                            <Text style={{
                                color: palette.onLime, fontSize: 12,
                                fontWeight: "700",
                            }}>{labels.cover}</Text>
                        </View>
                    ) : null}
                    <Pressable accessibilityRole="button"
                               accessibilityLabel={labels.remove}
                               onPress={() => onRemove(index)}
                               hitSlop={11}
                               style={({ pressed }) => ({
                                   position: "absolute", top: -6, end: -6,
                                   width: 28, height: 28, borderRadius: 999,
                                   backgroundColor: palette.danger,
                                   alignItems: "center", justifyContent: "center",
                                   opacity: pressed ? 0.8 : 1,
                               })}>
                        <Icon name="close" size={16} color={palette.onDanger} />
                    </Pressable>
                </View>
            </GestureDetector>
            {count > 1 ? (
                <View style={{
                    flexDirection: "row", justifyContent: "space-between",
                    marginTop: 2,
                }}>
                    {moveBtn(-1, labels.moveBack, I18nManager.isRTL ? "chevronRight" : "chevronLeft",
                        `${testIDPrefix}-left-${index}`)}
                    {moveBtn(1, labels.moveForward, I18nManager.isRTL ? "chevronLeft" : "chevronRight",
                        `${testIDPrefix}-right-${index}`)}
                </View>
            ) : null}
        </Animated.View>
    );
}

/** labels: { cover, remove, makeCover, moveBack, moveForward } —
 *  already-translated strings from the caller (i18n stays there).
 *  onReorder(nextImages) receives the full new order. */
export function SortableImages({
    images = [], palette, labels, onReorder, onRemove, onMakeCover,
    testIDPrefix = "post-image",
}) {
    const reduced = useReducedMotion();
    const [dragging, setDragging] = useState(false);
    const active = useSharedValue(-1);
    const translation = useSharedValue(0);
    const target = useSharedValue(-1);
    const drag = { active, translation, target };
    const list = Array.isArray(images) ? images : [];
    if (!list.length) return null;

    const commit = (from, to) => {
        const next = reorderMove(list, from, to);
        if (next !== list) onReorder?.(next);
    };
    // The gesture worklet mirrors dragTargetIndex (motionMath),
    // which the contract test verifies; worklets cannot call it.

    return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
                    scrollEnabled={!dragging}
                    style={{ marginTop: 10 }}
                    contentContainerStyle={{
                        gap: SORTABLE_GAP, paddingTop: 8, paddingEnd: 8,
                        paddingBottom: 4,
                    }}>
            {list.map((url, i) => (
                <SortableItem key={`${url}-${i}`} url={url} index={i}
                              count={list.length} palette={palette}
                              labels={labels} drag={drag} reduced={reduced}
                              onReorder={commit} onRemove={onRemove}
                              onMakeCover={onMakeCover}
                              onDragState={setDragging}
                              testIDPrefix={testIDPrefix} />
            ))}
        </ScrollView>
    );
}

export default SortableImages;
