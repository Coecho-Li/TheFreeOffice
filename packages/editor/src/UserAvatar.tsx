/**
 * User avatar with initials fallback and image error recovery.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { useEffect, useState } from "react";
import type { PublicUser } from "./account.ts";

export function userInitials(user: PublicUser): string {
  const source = (user.displayName || user.username || "?").trim();
  return source.slice(0, 2).toUpperCase();
}

export function UserAvatar({
  user,
  src,
  size = "small",
  alt = ""
}: {
  user: PublicUser;
  src?: string | null;
  size?: "small" | "large";
  alt?: string;
}) {
  const url = src !== undefined ? src : user.avatarUrl ?? null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    if (failedUrl && failedUrl !== url) setFailedUrl(null);
  }, [failedUrl, url]);
  const showImage = Boolean(url) && failedUrl !== url;
  const className = `avatar${size === "large" ? " avatar-lg" : ""}${showImage ? " avatar-has-image" : ""}`;
  if (showImage && url) {
    return (
      <span className={className}>
        <img src={url} alt={alt} onError={() => setFailedUrl(url)} />
      </span>
    );
  }
  return (
    <span className={className} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}>
      {userInitials(user)}
    </span>
  );
}
