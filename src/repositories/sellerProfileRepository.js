const { query } = require("../config/database");

const fields = "id, store_name, business_address AS store_location, description AS store_description, verification_status, delivery_fee";

function createSellerProfile(client, userId, store) {
  return client.query(
    `INSERT INTO public.seller_profiles (user_id, store_name, business_address, description, verification_status)
     VALUES ($1, $2, $3, $4, 'PENDING')`,
    [userId, store.name, store.location, store.description || null]
  );
}

async function getSellerProfile(userId) {
  const { rows } = await query(`SELECT ${fields} FROM public.seller_profiles WHERE user_id = $1`, [userId]);
  return rows[0];
}

async function updateStore(userId, store) {
  const { rows } = await query(
    `UPDATE public.seller_profiles SET store_name = $2, business_address = $3, description = $4, updated_at = NOW()
     WHERE user_id = $1 RETURNING ${fields}`,
    [userId, store.name, store.location, store.description || null]
  );
  return rows[0];
}

async function updateDelivery(userId, fee) {
  const { rows } = await query(
    `UPDATE public.seller_profiles SET delivery_fee = $2, updated_at = NOW() WHERE user_id = $1 RETURNING ${fields}`,
    [userId, fee]
  );
  return rows[0];
}

module.exports = { createSellerProfile, getSellerProfile, updateStore, updateDelivery };
