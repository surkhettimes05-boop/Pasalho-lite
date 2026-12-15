module.exports = {
  packagerConfig: {
    name: 'Pasalho POS',
    executableName: 'PasalhoPOS',
    asar: true,
    icon: require('node:path').join(__dirname, 'brand.ico'),
    ignore: [/^\/out($|\/)/, /^\/\.git($|\/)/],
  },
  makers: [{ name: '@electron-forge/maker-squirrel', config: { setupIcon: require('node:path').join(__dirname, 'brand.ico'), name: 'PasalhoPOS' } }],
};
