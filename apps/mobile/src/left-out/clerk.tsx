import type { ReactNode } from "react";

// Stands in for `@clerk/expo`; see `leftOutModules` in metro.base.js.
const signedOut = {
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  getToken: () => Promise.resolve(null),
} as const;

const noUser = { isLoaded: true, isSignedIn: false, user: null } as const;

const auth = () => signedOut;
const user = () => noUser;
export { auth as useAuth, user as useUser };
export const ClerkProvider = (props: { readonly children: ReactNode }) => props.children;
export function getClerkInstance(): never {
  throw new Error("This build has no account sign-in.");
}

export const AuthView = () => null;
export const UserProfileView = () => null;
export const resourceCache = undefined;
export const tokenCache = undefined;
