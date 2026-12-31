// Unified vector icon wrapper (batch 1, mobile twin of web
// components/ui/Icon.js): token colors, one stroke weight, no emoji.
// Backed by lucide-react-native; single swap point for Phosphor.
import React from "react";
import {
    Home, Search, Heart, MessageCircle, User, Plus, Bell, MapPin,
    Clock, ChevronDown, X, Check, Star, Phone, Share2, Bookmark,
    SlidersHorizontal, Grid2x2, List, CircleAlert, Inbox, RefreshCw,
    Settings, ShieldCheck, Tag, Eye, ArrowLeft, ArrowRight, Camera,
    Image as ImageIcon, Send, Ellipsis, ChevronLeft, ChevronRight,
    Trash2, Flag, Sparkles, Users, BadgeCheck, Download, Globe,
    Gavel, EyeOff, Pencil,
    Keyboard,
    CheckCircle2, CalendarClock, TriangleAlert, ShieldAlert, TrendingUp, TrendingDown, Scale, Shield, FileText, Wrench, Megaphone, Flame, Smartphone, Mic, Briefcase, Mail, Lock, BellOff, WifiOff, HelpCircle, Box, Hammer, PhoneOff, Video, Volume2, VolumeX, Building2, Car, Gift, Package, ShoppingBag, Store, ChevronUp, LogOut, Copy, Info, Ban, History, Coins, Award, Zap, GripVertical,
} from "lucide-react-native";
import { useThemeMode } from "../../ThemeContext";

const ICONS = {
    home: Home, search: Search, heart: Heart, chat: MessageCircle,
    user: User, plus: Plus, bell: Bell, pin: MapPin, clock: Clock,
    chevronDown: ChevronDown, close: X, check: Check, star: Star,
    phone: Phone, share: Share2, bookmark: Bookmark,
    filter: SlidersHorizontal,
    grid: Grid2x2, list: List,
    alert: CircleAlert, inbox: Inbox, refresh: RefreshCw,
    settings: Settings, shield: ShieldCheck, tag: Tag, eye: Eye,
    arrowLeft: ArrowLeft, arrowRight: ArrowRight,
    chevronLeft: ChevronLeft, chevronRight: ChevronRight,
    camera: Camera, image: ImageIcon,
    send: Send, more: Ellipsis,
    trash: Trash2, flag: Flag, sparkles: Sparkles, users: Users,
    badgeCheck: BadgeCheck, download: Download, globe: Globe,
    gavel: Gavel, eyeOff: EyeOff, pencil: Pencil,
    keyboard: Keyboard,
    checkCircle: CheckCircle2, calendarClock: CalendarClock, triangleAlert: TriangleAlert, shieldAlert: ShieldAlert, trendingUp: TrendingUp, trendingDown: TrendingDown, scale: Scale, shieldPlain: Shield, fileText: FileText, wrench: Wrench, megaphone: Megaphone, flame: Flame, smartphone: Smartphone, mic: Mic, briefcase: Briefcase, mail: Mail, lock: Lock, bellOff: BellOff, wifiOff: WifiOff, help: HelpCircle, box: Box, hammer: Hammer, phoneOff: PhoneOff, video: Video, volume: Volume2, volumeOff: VolumeX, building: Building2, car: Car, gift: Gift, package: Package, shoppingBag: ShoppingBag, store: Store, chevronUp: ChevronUp, logOut: LogOut, copy: Copy, info: Info, ban: Ban, history: History, coins: Coins, award: Award, zap: Zap, grip: GripVertical,
};

export function Icon({ name, size = 24, color, filled = false, strokeWidth = 1.8, label }) {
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
        <Cmp size={size} color={resolved} strokeWidth={strokeWidth}
             fill={filled ? resolved : "none"}
             accessibilityLabel={label}
             accessible={!!label} />
    );
}

export const ICON_NAMES = Object.keys(ICONS);
export default Icon;
