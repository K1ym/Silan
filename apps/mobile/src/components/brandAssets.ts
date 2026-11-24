import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const T3_CODE_BRAND_MARK_SOURCE =
  appVariant === "development"
    ? require("../../../../assets/silan/platform/dev/ios-1024.png")
    : appVariant === "preview"
      ? require("../../../../assets/silan/platform/nightly/ios-1024.png")
      : require("../../../../assets/silan/platform/prod/ios-1024.png");
