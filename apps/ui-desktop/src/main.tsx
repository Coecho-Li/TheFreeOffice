import React from "react";
import { createRoot } from "react-dom/client";
import "@tfo/design/tokens.css";
import "@tfo/design/primitives.css";
import "@tfo/editor/styles.css";
import { OfficeApp } from "@tfo/editor";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <OfficeApp shell="desktop" />
  </React.StrictMode>
);
