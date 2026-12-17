import React from "react";
const I = (paths) => function Icon({ size = 16, className = "" }) {
    return (React.createElement("svg", { className: "gb-ic " + className, width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, paths));
};
export const GitBranch = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "6", cy: "5", r: "2.2" }),
    React.createElement("circle", { cx: "6", cy: "19", r: "2.2" }),
    React.createElement("circle", { cx: "18", cy: "7", r: "2.2" }),
    React.createElement("path", { d: "M6 7.2v9.6" }),
    React.createElement("path", { d: "M18 9.2c0 4.5-6 3.5-11 7.6" })));
export const GitMerge = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "6", cy: "5", r: "2.2" }),
    React.createElement("circle", { cx: "6", cy: "19", r: "2.2" }),
    React.createElement("circle", { cx: "18", cy: "12", r: "2.2" }),
    React.createElement("path", { d: "M6 7.2v9.6" }),
    React.createElement("path", { d: "M6 7.5c0 3 3 4.5 9.8 4.5" })));
export const Rocket = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M5 15c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9A2.2 2.2 0 0 0 5 15z" }),
    React.createElement("path", { d: "M12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z" })));
export const Plus = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M12 5v14M5 12h14" })));
export const Trash = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" })));
export const Check = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M20 6L9 17l-5-5" })));
export const X = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M18 6L6 18M6 6l12 12" })));
export const Alert = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" }),
    React.createElement("path", { d: "M12 9v4M12 17h.01" })));
export const Refresh = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12A9 9 0 0 1 18.5 5.8L21 8" }),
    React.createElement("path", { d: "M21 3v5h-5M3 21v-5h5" })));
export const Swap = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M7 16V4M3 8l4-4 4 4M17 8v12M21 16l-4 4-4-4" })));
export const Tag = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z" }),
    React.createElement("circle", { cx: "7", cy: "7", r: "1.5" })));
export const Commit = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "12", cy: "12", r: "3.5" }),
    React.createElement("path", { d: "M3 12h5.5M15.5 12H21" })));
export const Grip = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "9", cy: "6", r: "1" }),
    React.createElement("circle", { cx: "15", cy: "6", r: "1" }),
    React.createElement("circle", { cx: "9", cy: "12", r: "1" }),
    React.createElement("circle", { cx: "15", cy: "12", r: "1" }),
    React.createElement("circle", { cx: "9", cy: "18", r: "1" }),
    React.createElement("circle", { cx: "15", cy: "18", r: "1" })));
export const Checkout = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3" })));
export const Copy = I(React.createElement(React.Fragment, null,
    React.createElement("rect", { x: "9", y: "9", width: "12", height: "12", rx: "2" }),
    React.createElement("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" })));
export const Search = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "11", cy: "11", r: "7" }),
    React.createElement("path", { d: "M21 21l-4.3-4.3" })));
export const Info = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "12", cy: "12", r: "9" }),
    React.createElement("path", { d: "M12 16v-4M12 8h.01" })));
export const Expand = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" })));
export const Shrink = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" })));
export const ZoomIn = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "11", cy: "11", r: "7" }),
    React.createElement("path", { d: "M21 21l-4.3-4.3M11 8v6M8 11h6" })));
export const ZoomOut = I(React.createElement(React.Fragment, null,
    React.createElement("circle", { cx: "11", cy: "11", r: "7" }),
    React.createElement("path", { d: "M21 21l-4.3-4.3M8 11h6" })));
export const Fit = I(React.createElement(React.Fragment, null,
    React.createElement("path", { d: "M3 9V5a2 2 0 0 1 2-2h4M15 3h4a2 2 0 0 1 2 2v4M21 15v4a2 2 0 0 1-2 2h-4M9 21H5a2 2 0 0 1-2-2v-4" })));
