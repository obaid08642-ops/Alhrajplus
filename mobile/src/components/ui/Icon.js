// Unified vector icon wrapper (batch 1, mobile twin of web
// components/ui/Icon.js): token colors, one stroke weight, no emoji.
// Backed by lucide-react-native; single swap point for Phosphor.
import React from "react";
import {
    Home, Search, Heart, MessageCircle, User, Plus, Bell, MapPin,
    Clock, ChevronDown, X, Check, Star, Phone, Share2, Bookmark,
    SlidersHorizontal, Grid2x2, List, CircleAlert, Inbox, RefreshCw,
    Settings, ShieldCheck, Tag, Eye, ArrowLeft, Camera,
    Image as ImageIcon, Send, Ellipsis,
} from "lucide-react-native";
import { useThemeMode } from "../../ThemeContext";

const ICONS = {
    home: Home, search: Search, heart: Heart, chat: MessageCircle,
    user: User, plus: Plus, bell: Bell, pin: MapPin, clock: Clock,
    chevronDown: ChevronDown, close: X, check: Check, star: Star,
    phone: Phone, share: Share2, bookmark: Bookmark,
    filter: SlidersHorizontal, grid: Grid2x2, list: List,
    alert: CircleAlert, inbox: Inbox, refresh: RefreshCw,
    settings: Settings, shield: ShieldCheck, tag: Tag, eye: Eye,
    arrowLeft: ArrowLeft, camera: Camera, image: ImageIcon,
    send: Send, more: Ellipsis,
};

export function Icon({ name, size = 24, color, filled = false, label }) {
    const { palette } = useThemeMode();
    const Cmp = ICONS[name];
    if (!Cmp) return null;
    const tokens = {
        text: palette.text, muted: palette.textMuted,
        primary: palette.primary, strong: palette.primaryStrong,
        active: palette.navActive, danger: palette.danger,
        success: palette.success, onPrimary: palette.onPrimary,
    };
    const resolved = tokens[color] || color || palette.text;
    return (
        <Cmp size={size} color={resolved} strokeWidth={1.8}
             fill={filled ? resolved : "none"}
             accessibilityLabel={label}
             accessible={!!label} />
    );
}

export const ICON_NAMES = Object.keys(ICONS);
export default Icon;
