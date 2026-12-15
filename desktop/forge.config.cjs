module.exports = {
  packagerConfig: {
    name: 'Pasalho POS',
    executableName: 'PasalhoPOS',
    asar: true,
    icon: `${__dirname}/brand.ico`,
    ignore: [/^\/out($|\/)/, /^\/\.git($|\/)/],
  },
  makers: [{ name: '@electron-forge/maker-squirrel', config: { setupIcon: `${__dirname}/brand.ico`, name: 'PasalhoPOS' } }],
};
