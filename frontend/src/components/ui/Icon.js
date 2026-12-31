// Unified vector icon wrapper (batch 1). Every UI icon goes through
// here: token colors only, one stroke weight, no emoji anywhere.
// Backed by lucide-react (already a dependency); this wrapper is the
// single swap point if/when the Phosphor package is approved and
// installed — call sites use names, never the library directly.
import React from "react";
import {
    Home, Search, Heart, MessageCircle, User, Plus, Bell, MapPin,
    Clock, ChevronDown, ChevronLeft, ChevronRight, X, Check, Star,
    Phone, Share2, Bookmark, Grid2x2, List, AlertCircle,
    Inbox, RefreshCw, Settings, ShieldCheck, Tag, Eye, ArrowLeft,
    ArrowRight, Camera, Image as ImageIcon, Send, MoreHorizontal,
    Trash2, Flag, Sparkles, Users, BadgeCheck, Download, Globe,
    Gavel, EyeOff, Pencil, SlidersHorizontal,
    Keyboard,
    CheckCircle2, CalendarClock, TriangleAlert, ShieldAlert, TrendingUp, TrendingDown, Scale, Shield, FileText, Wrench, Megaphone, Flame, Smartphone, Mic, Briefcase, Mail, Lock, BellOff, WifiOff, HelpCircle, Box, Hammer, PhoneOff, Video, Volume2, VolumeX, Building2, Car, Gift, Package, ShoppingBag, Store, ChevronUp, LogOut, Copy, Info, Ban, History, Coins, Award, Zap, GripVertical,
} from "lucide-react";

const ICONS = {
    home: Home, search: Search, heart: Heart, chat: MessageCircle,
    user: User, plus: Plus, bell: Bell, pin: MapPin, clock: Clock,
    chevronDown: ChevronDown, chevronLeft: ChevronLeft,
    chevronRight: ChevronRight, close: X, check: Check, star: Star,
    phone: Phone, share: Share2, bookmark: Bookmark, filter: SlidersHorizontal,
    grid: Grid2x2, list: List, alert: AlertCircle, inbox: Inbox,
    refresh: RefreshCw, settings: Settings, shield: ShieldCheck,
    tag: Tag, eye: Eye, arrowLeft: ArrowLeft, arrowRight: ArrowRight,
    camera: Camera, image: ImageIcon, send: Send, more: MoreHorizontal,
    trash: Trash2, flag: Flag, sparkles: Sparkles, users: Users,
    badgeCheck: BadgeCheck, download: Download, globe: Globe,
    gavel: Gavel, eyeOff: EyeOff, pencil: Pencil,
    keyboard: Keyboard,
    checkCircle: CheckCircle2, calendarClock: CalendarClock, triangleAlert: TriangleAlert, shieldAlert: ShieldAlert, trendingUp: TrendingUp, trendingDown: TrendingDown, scale: Scale, shieldPlain: Shield, fileText: FileText, wrench: Wrench, megaphone: Megaphone, flame: Flame, smartphone: Smartphone, mic: Mic, briefcase: Briefcase, mail: Mail, lock: Lock, bellOff: BellOff, wifiOff: WifiOff, help: HelpCircle, box: Box, hammer: Hammer, phoneOff: PhoneOff, video: Video, volume: Volume2, volumeOff: VolumeX, building: Building2, car: Car, gift: Gift, package: Package, shoppingBag: ShoppingBag, store: Store, chevronUp: ChevronUp, logOut: LogOut, copy: Copy, info: Info, ban: Ban, history: History, coins: Coins, award: Award, zap: Zap, grip: GripVertical,
};

const COLOR_TOKENS = {
    text: "var(--text)", muted: "var(--text-muted)",
    primary: "var(--primary)", strong: "var(--primary-strong)",
    active: "var(--nav-active)", danger: "var(--danger)",
    success: "var(--success)", onPrimary: "var(--on-primary)",
    inherit: "currentColor",
};

export function Icon({ name, size = 24, color = "inherit", filled = false,
                       strokeWidth = 1.8, label, style, ...rest }) {
    const Cmp = ICONS[name];
    if (!Cmp) return null;
    return (
        <Cmp size={size} strokeWidth={strokeWidth} aria-hidden={label ? undefined : true}
             role={label ? "img" : undefined} aria-label={label}
             fill={filled ? "currentColor" : "none"}
             style={{ color: COLOR_TOKENS[color] || color, flex: "0 0 auto", ...style }}
             {...rest} />
    );
}

export const ICON_NAMES = Object.keys(ICONS);
export default Icon;
