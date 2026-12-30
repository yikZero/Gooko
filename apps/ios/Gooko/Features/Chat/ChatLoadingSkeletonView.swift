import SwiftUI

/// Two exchanges in the chat's own proportions: widths follow the screen, so a wide iPad and a small phone both
/// get bubbles that look like the ones about to arrive.
struct ChatLoadingSkeletonView: View {
    var body: some View {
        GeometryReader { geo in
            let w = max(0, geo.size.width - 2 * PageMetrics.margin)
            VStack(alignment: .leading, spacing: 24) {
                HStack {
                    Spacer(minLength: 0)
                    SkeletonBar(width: w * 0.56, height: 40, radius: Radius.large)
                }
                VStack(alignment: .leading, spacing: 10) {
                    SkeletonBar(height: 14)
                    SkeletonBar(width: w * 0.74, height: 14)
                    SkeletonBar(width: w * 0.48, height: 14)
                }
                HStack {
                    Spacer(minLength: 0)
                    SkeletonBar(width: w * 0.4, height: 40, radius: Radius.large)
                }
                VStack(alignment: .leading, spacing: 10) {
                    SkeletonBar(height: 14)
                    SkeletonBar(width: w * 0.62, height: 14)
                }
                Spacer()
            }
            .padding(.horizontal, PageMetrics.margin)
            .padding(.top, 28)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .allowsHitTesting(false)
    }
}
