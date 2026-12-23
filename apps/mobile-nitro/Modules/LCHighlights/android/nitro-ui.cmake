set(LCH_LEXER "${CMAKE_CURRENT_LIST_DIR}/../lexer")

add_library(LCHighlightsLexer STATIC
  "${LCH_LEXER}/lc_highlights.c"
  "${LCH_LEXER}/Vendor/highlights/highlights.c"
  "${LCH_LEXER}/Vendor/wasm2c/wasm-rt-impl.c"
  "${LCH_LEXER}/Vendor/wasm2c/wasm-rt-mem-impl.c"
)

set_target_properties(LCHighlightsLexer PROPERTIES
  C_STANDARD 99
  C_EXTENSIONS ON
)

target_include_directories(LCHighlightsLexer
  PUBLIC "${LCH_LEXER}/include"
  PRIVATE
    "${LCH_LEXER}"
    "${LCH_LEXER}/Vendor"
    "${LCH_LEXER}/Vendor/highlights"
    "${LCH_LEXER}/Vendor/wasm2c"
)

# Plain malloc memory with explicit bounds checks: no guard-page signal handlers competing with ART.
target_compile_definitions(LCHighlightsLexer PRIVATE
  WASM_RT_USE_MMAP=0
  WASM_RT_MEMCHECK_BOUNDS_CHECK=1
  WASM_RT_SKIP_SIGNAL_RECOVERY=1
)

# Generated lexers are several times slower unoptimized, so Debug builds use -O2 too.
target_compile_options(LCHighlightsLexer PRIVATE -O2)

target_link_libraries(LCHighlights LCHighlightsLexer)
