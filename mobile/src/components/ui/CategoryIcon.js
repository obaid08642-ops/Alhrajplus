// Category icons (mobile): two-tone orange vector illustration on
// very-light-orange category background, radius 22. REPLACEABLE SET
// — final premium sample needs owner image approval before
// generalization (batch 2); do not claim approval. No emoji.
import React from "react";
import { View } from "react-native";
import Svg, { Path, Circle, Rect, Ellipse } from "react-native-svg";
import { useThemeMode } from "../../ThemeContext";

function shapes(palette) {
    const P = palette.primary;
    const T = palette.primaryTint;
    const B = palette.brandBlack;
    return {
        car: (<>
            <Path d="M8 30l3.2-9.5A4 4 0 0 1 15 18h18a4 4 0 0 1 3.8 2.5L40 30v7a2 2 0 0 1-2 2h-2.5a2 2 0 0 1-2-2v-1h-19v1a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2z" fill={P} />
            <Path d="M14.5 27l2.3-6h14.4l2.3 6z" fill={T} />
            <Circle cx="15" cy="34" r="3.4" fill={B} /><Circle cx="33" cy="34" r="3.4" fill={B} />
        </>),
        home: (<>
            <Path d="M24 7l16 13h-4v17a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V20H8z" fill={P} />
            <Rect x="20" y="27" width="8" height="12" rx="4" fill={T} />
            <Circle cx="24" cy="21" r="3" fill={T} />
        </>),
        phone: (<>
            <Rect x="15" y="6" width="18" height="36" rx="5" fill={P} />
            <Rect x="18.5" y="11" width="11" height="22" rx="2" fill={T} />
            <Circle cx="24" cy="37.5" r="2.2" fill={T} />
        </>),
        sofa: (<>
            <Path d="M13 14a4 4 0 0 1 4-4h14a4 4 0 0 1 4 4v8h2a4 4 0 0 1 4 4v8h-5v4h-5v-4H17v4h-5v-4H7v-8a4 4 0 0 1 4-4h2z" fill={P} />
            <Rect x="13" y="14" width="22" height="9" rx="3" fill={T} />
        </>),
        shirt: (<>
            <Path d="M17 8l-9 7 4 6 3-2v21a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V19l3 2 4-6-9-7a7 7 0 0 1-14 0z" fill={P} />
            <Path d="M17 8a7 7 0 0 0 14 0l-3.5-1.6a4.6 4.6 0 0 1-7 0z" fill={T} />
        </>),
        briefcase: (<>
            <Rect x="7" y="16" width="34" height="22" rx="5" fill={P} />
            <Rect x="7" y="25" width="34" height="4" fill={T} />
            <Rect x="20.5" y="23.5" width="7" height="7" rx="2" fill={B} />
        </>),
        paw: (<>
            <Ellipse cx="24" cy="31" rx="9" ry="7.5" fill={P} />
            <Circle cx="11" cy="22" r="4" fill={T} /><Circle cx="18" cy="15" r="4.4" fill={P} />
            <Circle cx="30" cy="15" r="4.4" fill={P} /><Circle cx="37" cy="22" r="4" fill={T} />
        </>),
        gamepad: (<>
            <Path d="M14 15h20a9 9 0 0 1 8.8 11l-1.6 6.4A5 5 0 0 1 34 34.6l-3.4-3.6H17.4L14 34.6a5 5 0 0 1-7.2-2.2L5.2 26A9 9 0 0 1 14 15z" fill={P} />
            <Circle cx="32" cy="22" r="2.3" fill={T} /><Circle cx="37" cy="27" r="2.3" fill={B} />
        </>),
        leaf: (<>
            <Path d="M40 8C24 8 10 18 9 34c-.2 3 1 5 4 5 16-1 27-13 27-31z" fill={P} />
        </>),
        gem: (<>
            <Path d="M14 8h20l7 10-17 22L7 18z" fill={P} />
            <Path d="M7 18h34" stroke={T} strokeWidth="2.6" />
        </>),
        tv: (<>
            <Rect x="6" y="12" width="36" height="25" rx="5" fill={P} />
            <Rect x="10.5" y="16.5" width="27" height="16" rx="3" fill={T} />
        </>),
        all: (<>
            <Rect x="8" y="8" width="14" height="14" rx="5" fill={P} />
            <Rect x="26" y="8" width="14" height="14" rx="5" fill={T} />
            <Rect x="8" y="26" width="14" height="14" rx="5" fill={T} />
            <Rect x="26" y="26" width="14" height="14" rx="5" fill={P} />
        </>),
    };
}


// Backend taxonomy key -> shape in this replaceable set. Unknown keys
// fall back to the "all" grid; never an emoji or a generic outline icon.
const CATEGORY_SHAPES = {
    cars: "car", realestate: "home", phones: "phone", electronics: "tv",
    furniture: "sofa", personal: "shirt", jobs: "briefcase",
    pets: "paw", livestock: "paw", services: "wrench", equipment: "wrench",
    games: "gamepad", kids: "baby", books: "book", books_courses: "book",
    sports: "dumbbell", garden: "leaf", food: "leaf",
    beauty_health: "gem", business: "briefcase", tickets_events: "watch",
    auctions: "gem", all: "all",
};
export function categoryShapeFor(key) {
    return CATEGORY_SHAPES[key] || "all";
}

export function CategoryIcon({ category = "all", size = 64, label }) {
    const { palette } = useThemeMode();
    const all = shapes(palette);
    return (
        <View accessibilityLabel={label} accessible={!!label}
              style={{
                  width: size, height: size, borderRadius: 22,
                  backgroundColor: palette.categoryBg,
                  alignItems: "center", justifyContent: "center",
              }}>
            <Svg width={size * 0.72} height={size * 0.72} viewBox="0 0 48 48">
                {all[category] || all[categoryShapeFor(category)]}
            </Svg>
        </View>
    );
}

export default CategoryIcon;
