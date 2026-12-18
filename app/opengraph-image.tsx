import { ImageResponse } from 'next/og';

export const alt = 'PredictPro — verified football predictions';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '90px',
          background: 'linear-gradient(135deg, #0B1C17 0%, #07110F 100%)',
          color: '#FFFFFF',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ width: 72, height: 8, borderRadius: 4, background: 'linear-gradient(90deg, #16A34A, #4ADE80)', marginBottom: 36 }} />
        <div style={{ display: 'flex', fontSize: 96, fontWeight: 800, lineHeight: 1.05 }}>
          <span>Predict</span>
          <span style={{ color: '#4ADE80' }}>Pro</span>
        </div>
        <div style={{ fontSize: 40, color: '#D1D5DB', marginTop: 28 }}>Verified football predictions</div>
        <div style={{ fontSize: 32, color: '#9CA3AF', marginTop: 14 }}>
          Daily tips, booking codes and results archive
        </div>
        <div style={{ fontSize: 28, color: '#4ADE80', marginTop: 64 }}>predictpro.online</div>
      </div>
    ),
    { ...size },
  );
}
