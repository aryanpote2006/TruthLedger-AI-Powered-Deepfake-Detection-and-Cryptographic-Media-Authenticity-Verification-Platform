import "@testing-library/jest-dom";

if (!globalThis.URL.createObjectURL) {
  globalThis.URL.createObjectURL = () => "blob:truthledger-preview";
}
if (!globalThis.URL.revokeObjectURL) {
  globalThis.URL.revokeObjectURL = () => undefined;
}
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
