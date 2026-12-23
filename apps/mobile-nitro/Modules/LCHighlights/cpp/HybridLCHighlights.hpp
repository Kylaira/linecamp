#pragma once

#include <LCHighlights/HybridLCHighlightsSpec.hpp>

namespace margelo::nitro::app::lchighlights {

class HybridLCHighlights : public HybridLCHighlightsSpec {
public:
  HybridLCHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::app::lchighlights
