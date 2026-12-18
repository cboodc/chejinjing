/* 站点配置：高德 Key 为前端公开 Key，请在高德控制台用域名白名单限制（cboodc.github.io） */
window.CJJ_CONFIG = {
  appName: '车进京 · 个人版',
  version: '0.4.0',
  amapKey: '220194f81d612984f47e82eb950d8760',
  amapSecurityCode: '252f3d0fe71024054980d688eb6f607c',
  amapPlugins: [
    'AMap.MassMarks',
    'AMap.PlaceSearch',
    'AMap.Driving',
    'AMap.Geolocation',
    'AMap.Geocoder'
  ].join(','),
  defaultCenter: [116.4074, 39.9042], // 北京
  defaultZoom: 11,
  repoUrl: 'https://github.com/cboodc/chejinjing'
};
window._AMapSecurityConfig = { securityJsCode: window.CJJ_CONFIG.amapSecurityCode };
