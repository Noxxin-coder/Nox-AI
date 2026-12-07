const { getVercelHandler } = require('../dist/src/vercel_handler.js');

module.exports = async function handler(request, response) {
  const vercelHandler = getVercelHandler();
  await vercelHandler(request, response);
};
