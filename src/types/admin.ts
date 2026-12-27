export interface AdminOverview {
  totalUsers: number
  totalSellers: number
  totalListings: number
  totalOrders: number
  totalRevenue: number
  monthlyListings: Array<{ month: string; count: number }>
  monthlyOrders: Array<{ month: string; count: number }>
}

export interface AdminUser {
  _id: string
  name: string
  email: string
  role: string
  sellerStatus: string | null
  isBanned: boolean
  orderCount?: number
  listingCount?: number
}

export interface AdminUserDetail extends AdminUser {
  businessName: string
  businessDescription: string
  profileImage: string | null
  orders: AdminOrder[]
  listings: AdminListing[]
}

export interface AdminOrder {
  _id: string
  status: string
  paymentStatus: string
  amount: number
  createdAt: Date
  buyerName?: string
  sellerName?: string
  listingTitle?: string
}

export interface AdminListing {
  _id: string
  title: string
  description: string
  categoryId: string
  categoryName?: string
  condition: string
  price: number
  location: string
  sellerId: string
  sellerName?: string
  status: string
  isFeatured: boolean
  views: number
  createdAt: Date
}

export interface AdminSeller extends AdminUser {
  listingCount: number
  orderCount: number
}

export interface AdminSellerDetail extends AdminSeller {
  listings: AdminListing[]
  orders: AdminOrder[]
  applications: SellerApplication[]
}

export interface SellerApplication {
  _id: string
  userId: string
  businessName: string
  businessDescription: string
  nidOrDocument: string
  status: string
  reviewedBy: string | null
  reviewedAt: Date | null
  createdAt: Date
}

export interface AdminTransaction {
  _id: string
  transactionId: string
  amount: number
  method: string
  status: string
  orderId: string
  buyerName?: string
  sellerName?: string
}

export interface AdminReview {
  _id: string
  rating: number
  comment: string
  createdAt: Date
  orderId: string
  listingTitle?: string
  reviewerName?: string
}
