// StandaloneFloatingTabBar — re-export shim. Batch 2 unified the two
// duplicated tab bars into FloatingTabBar.js (one ShaaryTabBar core,
// "tabs" and "standalone" modes); this file keeps existing imports
// working without a second implementation.
export {
  StandaloneFloatingTabBar as default,
  StandaloneFloatingTabBar,
  tabBarGeometryOf,
  tabBarColorOf,
  tabBarColorsOf,
  tabLabelOf,
  standaloneTabKeyOf,
} from "./FloatingTabBar";
