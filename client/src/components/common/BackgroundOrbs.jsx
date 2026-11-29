import React from 'react';

export const BackgroundOrbs = () => {
  return (
    <div className="fixed inset-0 pointer-events-none overflow-hidden z-0" aria-hidden="true">
      {/* Top-Right Soft Accent Radial Glow (Zero GPU blur filter) */}
      <div
        className="absolute -top-24 -right-24 w-[36rem] h-[36rem] rounded-full opacity-55"
        style={{
          background: 'radial-gradient(circle, rgba(111, 180, 242, 0.35) 0%, rgba(191, 227, 250, 0.16) 45%, transparent 72%)',
        }}
      />
      {/* Bottom-Left Soft Ocean Glow (Zero GPU blur filter) */}
      <div
        className="absolute -bottom-32 -left-32 w-[32rem] h-[32rem] rounded-full opacity-40"
        style={{
          background: 'radial-gradient(circle, rgba(142, 197, 245, 0.28) 0%, rgba(191, 227, 250, 0.12) 45%, transparent 72%)',
        }}
      />
    </div>
  );
};

export default BackgroundOrbs;
