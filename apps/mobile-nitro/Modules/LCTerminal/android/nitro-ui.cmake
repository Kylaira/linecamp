set(LINECAMP_REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../..")
set(LINECAMP_GHOSTTY_JNILIBS "${LINECAMP_REPO_ROOT}/apps/mobile/modules/lc-terminal/android/src/main/jniLibs")

add_library(lc-ghostty-vt SHARED IMPORTED)
set_target_properties(
  lc-ghostty-vt
  PROPERTIES IMPORTED_LOCATION "${LINECAMP_GHOSTTY_JNILIBS}/${ANDROID_ABI}/libghostty-vt.so"
)

target_include_directories(
  LCTerminal
  PRIVATE "${LINECAMP_REPO_ROOT}/native/libghostty-vt/include"
)

target_link_libraries(LCTerminal lc-ghostty-vt log)

# LCTerminal is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops LCTerminalJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
target_sources(
  NitroUIRuntime
  PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/LCTerminalJni.cpp"
)
target_include_directories(
  NitroUIRuntime
  PRIVATE "${LINECAMP_REPO_ROOT}/native/libghostty-vt/include"
)
target_link_libraries(NitroUIRuntime PRIVATE lc-ghostty-vt log)
