import Constants from "expo-constants";
import { Platform } from "react-native";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const isXCodeAndroid =
  Platform.OS === "android" && Constants.expoConfig?.extra?.xcodeAndroid === true;
export const mobileBrandName = isXCodeAndroid ? "X Code" : "T3 Code";

export const MOBILE_BRAND_MARK_SOURCE = isXCodeAndroid
  ? require("../../../../assets/code/icon-180.png")
  : appVariant === "development"
    ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
    : appVariant === "preview"
      ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
      : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
