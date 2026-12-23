(() => {
  const finish = () => {
    globalThis.__lcPreviewComposition?.resolve();
    delete globalThis.__lcPreviewComposition;
  };
  document.addEventListener(
    "compositionstart",
    () => {
      finish();
      globalThis.__lcPreviewComposition = Promise.withResolvers();
    },
    true,
  );
  document.addEventListener("compositionend", finish, true);
  document.addEventListener("blur", finish, true);
})();
