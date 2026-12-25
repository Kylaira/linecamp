import { initializeGT } from "gt-i18n";

/** Lets a program without a language setting print shared copy, in English. */
export const loadEnglishCopy = () => initializeGT({ defaultLocale: "en" });
