#pragma once

#include "HybridLCHighlightsSpec.hpp"

namespace margelo::nitro::lchighlights {

class HybridLCHighlights : public HybridLCHighlightsSpec {
public:
  HybridLCHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::lchighlights
